mod attachment_download;
mod history;
pub(crate) mod chat_updates;
pub(crate) mod work_window;
pub(crate) mod stash;
pub use history::{HistoryCursor, HistoryPage, SendPhase};
pub(crate) use history::HistoryError;
use crate::transcript::{Attachment, Message, ThreadItem};
use reqwest::{
    Url,
    blocking::{Client, RequestBuilder},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::Digest;
use std::time::Duration;

pub struct DeliveryOptions<'a> {
    pub reply: Option<&'a str>,
    pub ordered: bool,
    pub after: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub endpoint: String,
    #[serde(default)]
    pub instance_id: String,
    #[serde(default)]
    pub access_token: String,
}
#[derive(Clone)]
pub struct Host {
    window: std::sync::Arc<work_window::WindowBinding>,
    origin: Url,
    request_origin: String,
    pub(crate) cache_identity: String,
    pub(crate) read_receipt_identity: Option<String>,
    client: Client,
    sse_client: reqwest::Client,
    history_client: reqwest::Client,
    instance: String,
    token: String,
}
#[derive(Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    #[serde(default, skip_serializing)]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing)]
    pub step: Option<String>,
    #[serde(skip_serializing)]
    pub active_run_id: Option<String>,
    pub latest_reply_id: Option<String>,
    pub id: String,
    pub name: String,
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub threads: Vec<PersonaThread>,
    pub project_id: Option<String>,
    pub model: Option<ProjectModel>,
    #[serde(default)]
    pub last_activity_at_ms: u64,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub self_source: bool,
    #[serde(default)]
    #[serde(skip_serializing)]
    pub workers: Vec<Worker>,
    #[serde(default, skip_serializing)]
    pub subagents: std::collections::HashMap<String, Vec<Worker>>,
    #[serde(default, skip_serializing)]
    pub issue_links: std::collections::HashMap<String, Vec<LinkedIssue>>,
    /// Shared because catalog updates that omit finished workers keep the previous ones.
    #[serde(default, skip_serializing)]
    pub settled_workers: Option<std::sync::Arc<[SettledWorker]>>,
    #[serde(default)]
    #[serde(skip_serializing)]
    pub working: bool,
    #[serde(default, skip_serializing)]
    pub starting: bool,
    #[serde(default, skip_serializing)]
    pub image_generations: Vec<ImageGeneration>,
    #[serde(default)]
    #[serde(skip_serializing)]
    pub queued: bool,
    #[serde(skip_serializing)]
    pub attention: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing)]
    teams: Vec<Team>,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub struct LinkedIssue {
    pub host: String,
    pub repository: String,
    pub number: u64,
    pub title: String,
    pub state: String,
}

impl LinkedIssue {
    pub fn url(&self) -> Option<String> {
        let (owner, repo) = self.repository.split_once('/')?;
        if self.number == 0 || ![owner, repo].iter().all(|part| !matches!(*part, "" | "." | "..")
            && part.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))) {
            return None;
        }
        let origin = match self.host.as_str() {
            "github.com" => "https://github.com/",
            "source.tanstack.com" => "https://source.tanstack.com/@",
            _ => return None,
        };
        Some(format!("{origin}{}/issues/{}", self.repository, self.number))
    }
}

impl Channel {
    pub fn settled_workers(&self) -> &[SettledWorker] {
        self.settled_workers.as_deref().unwrap_or_default()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectModel {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub options: serde_json::Map<String, serde_json::Value>,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
struct Team {
    owner: String,
    title: String,
    #[serde(rename = "ownerRun")]
    owner_run: Option<Run>,
    assignments: Vec<Assignment>,
}
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    title: String,
    thread_id: Option<String>,
    run: Option<Run>,
}
#[derive(Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettledWorker {
    pub finished_at_ms: Option<u64>,
    pub branch: Option<String>,
    pub worktree: Option<String>,
    pub thread_id: String,
    pub title: String,
    pub status: Option<String>,
    pub model: Option<String>,
    pub driver_kind: Option<String>,
    pub reasoning_label: Option<String>,
    pub settled: Option<bool>,
    pub timing: Option<Timing>,
}

impl SettledWorker {
    pub fn task_title(&self) -> String {
        task_name(&self.title).unwrap_or_else(|| "Untitled task".into())
    }
    pub fn status_label(&self) -> &str {
        match self.status.as_deref() {
            Some("completed") => "Finished",
            Some("failed") => "Failed",
            Some("usage-limit") => "Usage limit",
            Some("interrupted") => "Interrupted",
            Some("cancelled") => "Cancelled",
            Some("rolled_back") => "Rolled back",
            Some("idle") => "Idle",
            _ => "Settled",
        }
    }
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectJob {
    pub id: String,
    pub title: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worker {
    pub thread_id: String,
    pub title: String,
    pub job: Option<ProjectJob>,
    pub preview: Option<String>,
    #[serde(flatten)]
    pub run: Run,
}
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub branch: Option<String>,
    pub worktree: Option<String>,
    pub timing: Option<Timing>,
    pub active_run_id: Option<String>,
    pub run_id: Option<String>,
    pub status: String,
    pub title: Option<String>,
    pub attention: Option<String>,
    #[serde(default)]
    pub paused: bool,
    pub snooze: Option<WorkerSnooze>,
    pub driver_kind: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub reasoning_label: Option<String>,
    #[serde(default)]
    pub active_subagent_count: Option<usize>,
}
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerSnooze {
    pub kind: String,
    pub until: Option<String>,
    pub reset_at: Option<String>,
    #[serde(default)]
    pub auto_resume: bool,
}
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timing {
    pub(crate) start_ms: u64,
    pub(crate) end_ms: Option<u64>,
}
impl Timing {
    pub fn is_live(&self) -> bool { self.end_ms.is_none() }
    pub fn elapsed(&self, host_now_ms: u64) -> String {
        let seconds = self.end_ms.unwrap_or(host_now_ms).saturating_sub(self.start_ms) / 1000;
        if seconds >= 3600 {
            format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
        } else {
            format!("{}:{:02}", seconds / 60, seconds % 60)
        }
    }
}
#[cfg(test)]
fn attention(value: Option<&str>) -> Option<&'static str> {
    match value {
        Some("question") => Some("Needs your response"),
        Some("approval") => Some("Approval needed"),
        _ => None,
    }
}
/// Splits a delegation brief into the role it names ("Act as the implementation sub-agent for
/// this task.") and what follows it.
fn brief(text: &str) -> (Option<&str>, &str) {
    let text = text.trim();
    if let Some(rest) = text.strip_prefix("Act as the ")
        && let Some(end) = rest.find(" for this task")
    {
        let after = rest[end + " for this task".len()..].trim_start_matches(['.', ':']);
        return (Some(rest[..end].trim()), after.trim());
    }
    (None, text)
}

/// A one-line task name from a thread title or brief: the first line that isn't delegation
/// boilerplate, cut at its first sentence. A title the host already cut short loses its
/// partial word instead of showing "integr...".
fn task_name(text: &str) -> Option<String> {
    // Thread titles can be clipped mid-JSON. Only surface the assignment goal.
    let goal;
    let text = if let Some(raw) = text.strip_prefix(r#"Outcome to review (lead criteria) {"goal":"#) {
        let mut input = serde_json::Deserializer::from_str(raw);
        goal = String::deserialize(&mut input).ok().or_else(|| {
            let prefix = raw.strip_prefix('"')?.strip_suffix("...")?;
            serde_json::from_str::<String>(&format!("\"{prefix}...\"")).ok()
        })?;
        &goal
    } else if text.starts_with("Outcome to review (lead criteria)") {
        return None;
    } else { text };
    let (_, rest) = brief(text);
    let line = rest
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("You are "))?;
    let line = line
        .strip_prefix("Task:")
        .or_else(|| line.strip_prefix("Goal:"))
        .unwrap_or(line)
        .trim();
    let (line, cut) = match line.strip_suffix("...").or_else(|| line.strip_suffix('…')) {
        Some(head) => (
            head.rsplit_once(' ').map_or(head, |(words, _)| words).trim_end_matches([',', ';', ':', ' ']),
            true,
        ),
        None => (line, false),
    };
    let sentence = line
        .char_indices()
        .find(|&(i, ch)| {
            matches!(ch, '.' | '!' | '?')
                && line[i + 1..].starts_with(' ')
                && i > 12
        })
        .map_or(line, |(i, _)| &line[..i]);
    let sentence = sentence.trim_end_matches('.').trim();
    if sentence.is_empty() {
        return None;
    }
    let mut name = sentence.to_string();
    if cut && sentence.len() == line.len() {
        name.push('…');
    }
    Some(name)
}

impl Worker {
    /// What the worker is doing, in words a person would use. Never the model or provider.
    pub fn task_title(&self) -> String {
        [Some(self.title.as_str()), self.run.title.as_deref()]
            .into_iter()
            .flatten()
            .find_map(task_name)
            .unwrap_or_else(|| "Untitled task".into())
    }
    /// The role a delegation brief gave the worker, such as "Implementation sub-agent".
    pub fn role(&self) -> Option<String> {
        let role = [Some(self.title.as_str()), self.run.title.as_deref()]
            .into_iter()
            .flatten()
            .find_map(|text| brief(text).0)?;
        let mut chars = role.chars();
        let first = chars.next()?;
        Some(first.to_uppercase().chain(chars).collect())
    }
    pub fn name(&self) -> &str {
        self.run
            .title
            .as_deref()
            .filter(|name| {
                !name.is_empty() && !name.starts_with("Act as the ")
            })
            .or(self.run.driver_kind.as_deref())
            .unwrap_or("Worker")
    }
}
impl Run {
    pub fn status_label(&self) -> &str {
        match self.status.as_str() {
            "completed" | "succeeded" => "Finished",
            "failed" => "Failed",
            "cancelled" | "interrupted" | "stopped" => "Stopped",
            status => status,
        }
    }
    #[cfg(test)]
    pub fn activity(&self) -> Option<&'static str> {
        attention(self.attention.as_deref()).or_else(|| self.non_attention_activity())
    }
    pub fn non_attention_activity(&self) -> Option<&'static str> {
        match self.status.as_str() {
            _ if self.paused => Some("Paused"),
            "paused" => Some("Paused"),
            "running" | "in_progress" => Some("Working"),
            "waiting" => Some("Waiting"),
            "pending" | "queued" => Some("Queued"),
            "preparing" | "starting" => Some("Starting"),
            _ if self.snooze.is_some() => Some("Snoozed"),
            _ => None,
        }
    }
    pub fn exact_run_id(&self) -> Option<&str> {
        self.active_run_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .or_else(|| self.run_id.as_deref().filter(|id| !id.trim().is_empty()))
    }
    pub fn active_subagent_count(&self) -> usize {
        self.active_subagent_count.unwrap_or(0)
    }
}
impl Channel {
    pub(super) fn merge_team_runs(&mut self) {
        for team in &self.teams {
            let owner = team
                .owner_run
                .as_ref()
                .map(|run| (&team.owner, &team.title, run));
            let tasks = team.assignments.iter().filter_map(|task| {
                Some((task.thread_id.as_ref()?, &task.title, task.run.as_ref()?))
            });
            for (id, title, run) in owner.into_iter().chain(tasks) {
                let worker = Worker {
                    thread_id: id.clone(),
                    title: title.clone(),
                    job: None,
                    preview: None,
                    run: run.clone(),
                };
                if let Some(existing) = self.workers.iter_mut().find(|w| w.thread_id == *id) {
                    let mut worker = worker;
                    if let Some(prefix) = worker.title.strip_suffix("...")
                        && existing.title.starts_with(prefix)
                        && existing.title.len() > worker.title.len()
                    {
                        worker.title = existing.title.clone();
                    }
                    if worker.run.active_subagent_count.is_none() {
                        worker.run.active_subagent_count = existing.run.active_subagent_count;
                    }
                    if worker.run.branch.is_none() && worker.run.worktree.is_none() {
                        worker.run.branch.clone_from(&existing.run.branch);
                        worker.run.worktree.clone_from(&existing.run.worktree);
                    }
                    worker.job = existing.job.clone();
                    worker.preview = existing.preview.clone();
                    *existing = worker;
                } else {
                    self.workers.push(worker);
                }
            }
        }
    }
    #[cfg(test)]
    pub fn activity(&self) -> Option<&'static str> {
        attention(self.attention.as_deref())
            .or_else(|| {
                self.workers
                    .iter()
                    .find_map(|w| attention(w.run.attention.as_deref()))
            })
            .or_else(|| self.non_attention_activity())
    }
    pub fn non_attention_activity(&self) -> Option<&'static str> {
        if self.working {
            Some("Working")
        } else if self.queued {
            Some("Queued")
        } else if self.starting {
            Some("Starting")
        } else {
            None
        }
    }
}
#[derive(Deserialize, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    // The startup cache omits finished workers, so it cannot resume this revision.
    #[serde(default, skip_serializing)]
    pub(crate) worker_revision: Option<String>,
    /// Names only the finished workers, so it survives pins, replies and run changes.
    #[serde(default, skip_serializing)]
    pub(crate) worker_history_revision: Option<String>,
    #[serde(default, skip_serializing)]
    pub(crate) pull_events: Vec<crate::workspace_view::review::PullEvent>,
    pub environment_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub ordered_chat_delivery: bool,
    #[serde(default, skip_serializing)]
    pub ordered_persona_delivery: bool,
    #[serde(default, skip_serializing)]
    pub inline_chat_window: bool,
    #[serde(default, skip_serializing)]
    pub project_model_picker: bool,
    pub latest_reply_id: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing)]
    pub server_time_ms: u64,
    pub project_bots: Vec<Channel>,
    #[serde(default, skip_serializing)]
    pub activity_workers: Option<Vec<ActivityWorker>>,
    #[serde(default, skip_serializing)]
    pub provider_startup: std::collections::HashMap<String, String>,
    #[serde(default, skip_serializing)]
    pub activity_workers_current: Option<bool>,
    #[serde(skip)]
    pub(crate) waiting_for_workers: bool,
    #[serde(default, skip_serializing)]
    pub unfinished_work: Option<Vec<UnfinishedWork>>,
    #[serde(default, skip_serializing)]
    pub generating_image: bool,
    #[serde(default)]
    pub personas: Vec<Persona>,
}

impl Catalog {
    /// The revision to ask the host to resume from, preferring the finished-worker one.
    /// Neither is usable unless every project's finished workers are held in memory.
    pub(crate) fn resumable_worker_revision(&self) -> Option<&str> {
        if self.environment_id.is_none() || self.activity_workers_current != Some(true)
            || self.project_bots.iter().any(|p| p.settled_workers.is_none()) { return None; }
        [&self.worker_history_revision, &self.worker_revision].into_iter().flatten().map(String::as_str)
            .find(|revision| revision.len() == 64 && revision.bytes().all(|b| b.is_ascii_hexdigit()))
    }

    /// Shares the finished workers the host left out from the previous catalog of the
    /// same environment and exact project conversation. An empty list is not left out.
    pub(crate) fn keep_settled_workers(&mut self, previous: &Catalog) {
        if self.environment_id.is_none() || self.environment_id != previous.environment_id
            || self.project_bots.iter().all(|p| p.settled_workers.is_some()) { return; }
        fn identity(p: &Channel) -> (&str, Option<&str>, Option<&str>) {
            (&p.id, p.project_id.as_deref(), p.thread_id.as_deref())
        }
        let mut held = std::collections::HashMap::with_capacity(previous.project_bots.len());
        for old in &previous.project_bots {
            held.entry(identity(old)).or_insert(&old.settled_workers);
        }
        let mut kept = false;
        for project in &mut self.project_bots {
            if project.settled_workers.is_none() && let Some(rows) = held.get(&identity(project)).copied() {
                project.settled_workers.clone_from(rows);
                kept = true;
            }
        }
        // Kept rows belong to the previous revision. Do not let a different one vouch for them.
        let same = |new: &Option<String>, old: &Option<String>| new.is_some() && new == old;
        if kept && !same(&self.worker_history_revision, &previous.worker_history_revision)
            && !same(&self.worker_revision, &previous.worker_revision)
        {
            self.worker_history_revision = None;
        }
    }
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnfinishedWork {
    pub id: String,
    pub title: String,
    pub status: String,
    pub reason: String,
    pub project_id: Option<String>,
    pub target: Option<UnfinishedTarget>,
    pub category: Option<AttentionCategory>,
    pub controls: Option<AttentionControls>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AttentionCategory { Blocked, Held, Review }

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionControls {
    pub revision: String,
    pub dismiss: DismissAttention,
    pub retry: RetryAttention,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DismissAttention { Available, Unavailable { reason: String } }

#[derive(PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum RetryAttention {
    ProjectChat { bot_id: String, thread_id: String },
    Unavailable { reason: String },
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionSnapshot {
    pub environment_id: Option<String>,
    pub project_ids: Vec<String>,
    pub items: Vec<UnfinishedWork>,
    pub work_plan: Option<WorkPlan>,
}

#[derive(PartialEq, Eq, Deserialize)]
pub struct WorkPlan {
    #[serde(default, rename = "canArchive")]
    pub can_archive: bool,
    pub revision: String,
    pub items: Vec<PlanStep>,
}

impl WorkPlan {
    pub fn needs_attention(&self) -> bool {
        // Waiting dependents can offer pause/cancel even when their prerequisite is historical.
        self.items.iter().any(|step| match step.state.as_str() {
            "running" | "ready" | "approval" | "paused" => true,
            "review" | "blocked" | "incomplete" => !step.actions.is_empty(),
            _ => false,
        })
    }
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub id: String,
    pub title: String,
    pub state: String,
    pub attempt: usize,
    pub dependencies: Vec<String>,
    pub waiting_for: Vec<String>,
    pub workers: Vec<StepWorker>,
    pub actions: Vec<String>,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepWorker {
    pub project_id: String,
    pub thread_id: String,
    pub status: String,
    pub verdict: Option<String>,
    pub reason: Option<String>,
}

#[derive(Deserialize)]
pub struct PlanDetail {
    pub id: String,
    pub revision: String,
    pub request: String,
    pub criteria: String,
    pub projects: Vec<String>,
}

pub struct AttentionError {
    pub message: String,
    pub clear_snapshot: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum AttentionReceipt {
    PlanDetail(PlanDetail),
    PlanUpdated { id: String },
    Dismissed { id: String },
    ProjectChat { bot_id: String, thread_id: String, draft: String },
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum UnfinishedTarget {
    PullRequest { url: String },
    Worker { thread_id: String },
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityWorker {
    pub thread_id: String,
    pub root_thread_id: String,
    #[serde(default)]
    pub title: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Persona {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub updated_at: Option<String>,
    pub thread_id: Option<String>,
    pub latest_reply_id: Option<String>,
    /// When the persona last replied in its conversation.
    #[serde(default, skip_serializing)]
    pub latest_reply_at: Option<String>,
    #[serde(default, skip_serializing)]
    pub preview: Option<String>,
    #[serde(default, skip_serializing)]
    pub preview_at: Option<String>,
    /// The persona's job, one sentence.
    #[serde(default, skip_serializing)]
    pub description: Option<String>,
    pub attention: Option<String>,
    #[serde(default, skip_serializing)]
    pub working: bool,
    /// The persona's own model choice; `None` uses its default.
    #[serde(default, skip_serializing)]
    pub model: Option<ProjectModel>,
    #[serde(default, skip_serializing)]
    pub image_generations: Vec<ImageGeneration>,
    #[serde(default, skip_serializing)]
    pub threads: Vec<PersonaThread>,
}
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageGeneration {
    pub thread_id: String,
    pub status: String,
}
#[derive(Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadGroup {
    pub id: String,
    pub name: String,
}
#[derive(Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaThread {
    pub thread_id: String,
    pub active_run_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub model: Option<ProjectModel>,
    #[serde(default, skip_serializing)]
    pub group: Option<ThreadGroup>,
    pub title: Option<String>,
    pub latest_reply_id: Option<String>,
    pub unread: Option<bool>,
    pub attention: Option<String>,
    #[serde(default)]
    pub working: bool,
    #[serde(default, skip_serializing)]
    pub executing: Option<bool>,
}
impl PersonaThread {
    pub fn status(&self) -> Option<&'static str> {
        persona_status(self.attention.as_deref(), self.working)
    }
}
impl Persona {
    pub fn status(&self) -> Option<&'static str> {
        persona_status(self.attention.as_deref(), self.working)
    }

    pub fn thread_status(&self, thread: Option<&str>) -> Option<&'static str> {
        let id = thread.or(self.thread_id.as_deref());
        self.threads.iter().find(|t| Some(t.thread_id.as_str()) == id)
            .map_or_else(|| if thread.is_none() && self.threads.is_empty() { self.status() } else { None }, PersonaThread::status)
    }
}

fn persona_status(attention: Option<&str>, working: bool) -> Option<&'static str> {
    match attention {
        Some("approval") => Some("Approval needed"),
        Some("question") => Some("Needs your response"),
        _ if working => Some("Working"),
        _ => None,
    }
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateRequest {
    pub id: String,
    pub thread_id: String,
    pub main: bool,
    pub title: String,
    pub kind: String,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub handoff: bool,
    #[serde(default)]
    pub username: bool,
}

#[derive(Deserialize)]
struct PendingInputsEnvelope {
    #[serde(default, rename = "privateRequests")]
    private_requests: Vec<PrivateRequest>,
    #[serde(default)]
    requests: Vec<PendingInputRequest>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
}
impl QuestionOption {
    pub fn answer_value(&self) -> &str {
        self.value.as_deref().unwrap_or(&self.label)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionQuestion {
    pub id: String,
    #[serde(default)]
    pub header: Option<String>,
    pub question: String,
    #[serde(default)]
    pub options: Vec<QuestionOption>,
    #[serde(default)]
    pub multi_select: Option<bool>,
    #[serde(default)]
    pub allow_custom_answer: Option<bool>,
    #[serde(default)]
    pub initial_answer: Option<String>,
    #[serde(default)]
    pub required: Option<bool>,
}
impl DecisionQuestion {
    pub fn is_multi_select(&self) -> bool {
        self.multi_select == Some(true)
    }
    pub fn allows_custom(&self) -> bool {
        self.allow_custom_answer != Some(false)
    }
    pub fn is_required(&self) -> bool {
        self.required != Some(false)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingInputRequest {
    pub key: String,
    #[serde(default)]
    pub environment_id: String,
    #[serde(default)]
    pub thread_id: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_title: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub questions: Vec<DecisionQuestion>,
    #[serde(default)]
    pub schema_hash: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub responding: bool,
    #[serde(default)]
    pub blocking: Option<bool>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub first_seen_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoordinatorSession {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub epoch: Option<String>,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub executing: Option<bool>,
    #[serde(default)]
    pub environment_id: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub active_work_id: Option<String>,
    #[serde(default)]
    pub active_run_id: Option<String>,
    /// What the running turn is doing now, such as "Looking into it…".
    #[serde(default)]
    pub step: Option<String>,
    /// When the running turn's request started.
    #[serde(default)]
    pub step_started_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoordinatorPendingRequest {
    #[serde(default, deserialize_with = "provided_decisions")]
    pub allowed_decisions: Option<Vec<String>>,
    pub key: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub live: bool,
    #[serde(default)]
    pub blocking: Option<bool>,
    #[serde(default)]
    pub schema_hash: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub questions: Vec<DecisionQuestion>,
}

// Only an omitted field means a legacy host. An explicit null or malformed
// list must never restore choices the provider did not offer.
fn provided_decisions<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<Vec<String>>, D::Error> {
    let value = Value::deserialize(de)?;
    Ok(Some(serde_json::from_value(value).unwrap_or_default()))
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptSuggestion {
    pub thread_id: String,
    pub run_id: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct WorkerPermission {
    pub allowed_decisions: Vec<String>,
    pub key: String,
    pub kind: String,
    pub status: String,
    pub live: bool,
    pub blocking: bool,
    pub summary: String,
    pub environment_id: String,
    pub project_id: String,
    pub thread_id: String,
    pub run_id: String,
    pub title: String,
    pub project_title: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoordinatorStatus {
    pub prompt_suggestion: Option<PromptSuggestion>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub session: Option<CoordinatorSession>,
    #[serde(default)]
    pub pending: Vec<CoordinatorPendingRequest>,
    #[serde(default)]
    pub worker_permissions: Vec<WorkerPermission>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ApprovalChoice {
    AcceptOnce,
    Decline,
    Cancel,
}
impl ApprovalChoice {
    pub fn wire_value(self) -> &'static str {
        match self {
            Self::AcceptOnce => "accept",
            Self::Decline => "decline",
            Self::Cancel => "cancel",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::AcceptOnce => "Approve once",
            Self::Decline => "Decline",
            Self::Cancel => "Cancel",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PendingInputReceipt {
    Answered { sequence: i64 },
    Resolved,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CoordinatorAnswerReceipt {
    AwaitingProviderAck,
    Accepted,
}

#[derive(Clone, Debug)]
pub struct DecisionsSnapshot {
    pub pending_inputs: Result<Vec<PendingInputRequest>, String>,
    pub coordinator: Result<CoordinatorStatus, String>,
}

impl Host {
    pub fn new(connection: Connection, paired_origin: Option<&str>) -> Result<Self, String> {
        let origin = Url::parse(&connection.endpoint).map_err(|_| "Invalid Tot host address.")?;
        let local = ["localhost", "127.0.0.1", "[::1]"].contains(&origin.host_str().unwrap_or(""));
        if !(origin.scheme() == "https"
            || (origin.scheme() == "http" && local && connection.access_token.is_empty()))
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || (!connection.access_token.is_empty() && connection.instance_id.is_empty())
        {
            return Err("Choose a paired HTTPS host or a local Tot service.".into());
        }
        let request_origin = match paired_origin {
            Some(value) => {
                let approved = Url::parse(value).map_err(|_| "Invalid paired origin.")?;
                let authority = value.strip_prefix("https://").and_then(|part| {
                    let host = part.strip_suffix('/').unwrap_or(part);
                    (!host.is_empty()
                        && !host.contains(['/', '@', '?', '#', '\\'])
                        && !host.chars().any(char::is_whitespace))
                    .then_some(host)
                });
                if authority.is_none()
                    || approved.scheme() != "https"
                    || approved.host().is_none()
                    || approved.path() != "/"
                    || approved.query().is_some()
                    || approved.fragment().is_some()
                    || !approved.username().is_empty()
                    || approved.password().is_some()
                {
                    return Err("Invalid paired origin.".into());
                }
                approved.origin().ascii_serialization()
            }
            None => origin.origin().ascii_serialization(),
        };
        let client = Client::builder()
            .redirect(Policy::none())
            .pool_idle_timeout(Duration::from_secs(20))
            .tcp_keepalive(Duration::from_secs(10))
            .timeout(Duration::from_secs(15));
        let client = if local { client.no_proxy() } else { client }
            .build().map_err(|e| e.to_string())?;
        let sse_client = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .tcp_keepalive(Duration::from_secs(10))
            // Blood sends a heartbeat every 15s. Allow two missed beats
            // plus scheduling slack before replacing a silent connection.
            .read_timeout(Duration::from_secs(35));
        let sse_client = if local { sse_client.no_proxy() } else { sse_client }
            .build().map_err(|e| e.to_string())?;
        // Opening a conversation waits on this client. A pooled connection that went stale
        // while the computer slept or changed networks would otherwise hang until the timeout
        // before the retry: drop idle connections soon, probe live ones, and fail fast on connect.
        let history_client = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(20))
            .tcp_keepalive(Duration::from_secs(10))
            .timeout(Duration::from_secs(15));
        let history_client = if local { history_client.no_proxy() } else { history_client }
            .build().map_err(|e| e.to_string())?;
        // Keep cached sidebar data local to the endpoint and pairing that supplied it.
        let cache_identity = format!("{}\n{}\n{}", origin.origin().ascii_serialization(),
            connection.instance_id, sha2::Sha256::digest(connection.access_token.as_bytes()).iter()
                .map(|byte| format!("{byte:02x}")).collect::<String>());
        Ok(Self {
            cache_identity,
            read_receipt_identity: None,
            window: Default::default(),
            origin,
            request_origin,
            client,
            sse_client,
            history_client,
            instance: connection.instance_id,
            token: connection.access_token,
        })
    }
    fn send_request(&self, request: RequestBuilder) -> Result<reqwest::blocking::Response, String> {
        let mut request = request.header("origin", &self.request_origin);
        if !self.token.is_empty() {
            request = request.bearer_auth(&self.token);
        }
        if !self.instance.is_empty() {
            request = request.header("x-tot-instance", &self.instance);
        }
        request.send().map_err(|error| {
            if error.is_timeout() && !error.is_connect() {
                "The Tot host did not respond in time.".into()
            } else {
                "Could not reach the Tot host.".into()
            }
        })
    }
    fn response(&self, request: RequestBuilder) -> Result<reqwest::blocking::Response, String> {
        self.validate_response(self.send_request(request)?)
    }
    fn validate_response(&self, response: reqwest::blocking::Response) -> Result<reqwest::blocking::Response, String> {
        if !response.status().is_success() {
            let status = response.status();
            let detail = response
                .json::<Value>()
                .ok()
                .and_then(|v| v.get("error")?.as_str().map(str::trim).map(str::to_owned))
                .filter(|msg| !msg.is_empty())
                .map(|msg| {
                    if msg.chars().count() > 360 {
                        let truncated: String = msg.chars().take(359).collect();
                        format!("{truncated}…")
                    } else {
                        msg
                    }
                });
            return Err(detail.unwrap_or_else(|| format!("The host returned {status}.")));
        }
        if !self.instance_matches(&response) {
            return Err("The host identity changed. Reconnect to Tot.".into());
        }
        Ok(response)
    }
    fn instance_matches(&self, response: &reqwest::blocking::Response) -> bool {
        self.instance.is_empty() || response.headers().get("x-tot-instance")
            .and_then(|value| value.to_str().ok()) == Some(self.instance.as_str())
    }
    #[cfg(test)]
    pub(crate) fn set_sse_fixture_read_timeout(&mut self, timeout: Duration) {
        self.sse_client = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(timeout)
            .build()
            .unwrap();
    }
    fn decode_blocking_json<T: DeserializeOwned>(
        mut response: reqwest::blocking::Response,
        unreadable: &str,
    ) -> Result<T, String> {
        use std::io::Read;
        let gzip = response
            .headers()
            .get(reqwest::header::CONTENT_ENCODING)
            .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"gzip"));
        let mut bytes = Vec::new();
        response.read_to_end(&mut bytes).map_err(|_| unreadable.to_owned())?;
        let mut decoded = Vec::new();
        let json = if gzip {
            flate2::read::GzDecoder::new(bytes.as_slice())
                .read_to_end(&mut decoded)
                .map_err(|_| unreadable.to_owned())?;
            decoded.as_slice()
        } else {
            bytes.as_slice()
        };
        serde_json::from_slice(json).map_err(|_| unreadable.to_owned())
    }
    fn execute<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, String> {
        let response = self.response(
            request
                .header("accept", "application/json")
                .header(reqwest::header::ACCEPT_ENCODING, "gzip"),
        )?;
        Self::decode_blocking_json(response, "The host returned an unreadable response.")
    }
    pub(crate) fn context_meter(&self, thread: Option<&str>) -> Option<(u64, u64)> {
        #[derive(Deserialize)]
        struct Reading { used: u64, limit: u64 }
        let path = if thread.is_some() { "/api/agent" } else { "/api/messages" };
        let request = self.client.get(self.origin.join(path).ok()?).query(&[
            ("view", Some("context")), ("threadId", thread), ("meter", Some("1")),
        ]);
        let r: Reading = self.execute(request).ok()?;
        (r.limit > 0).then_some((r.used, r.limit))
    }

    pub(crate) fn context_usage(&self, thread: Option<&str>, environment: Option<&str>) -> Result<crate::work_area_context::Report, String> {
        let path = if thread.is_some() { "/api/agent" } else { "/api/messages" };
        let request = self.client.get(self.origin.join(path).unwrap()).query(&[
            ("view", Some("context")), ("threadId", thread), ("environmentId", environment),
        ]);
        self.execute(request)
    }

    pub(crate) fn changed_projects(&self, cursor: &str) -> Result<crate::workspace_view::changes_menu::Inventory, String> {
        self.execute(self.client.get(self.origin.join("/api/workbench/changed-projects").unwrap())
            .query(&[("cursor", cursor)]))
    }
    fn attachment_url(&self, item: &Attachment) -> Result<Url, String> {
        let invalid = || "This attachment address is not supported.".to_owned();
        match (&item.thread_id, &item.item_id, item.url.as_deref()) {
            (Some(thread), Some(message), _) => {
                let mut url = self.origin.join("/api/agent").unwrap();
                url.query_pairs_mut().extend_pairs([
                    ("threadId", thread), ("itemId", message), ("attachmentId", &item.id),
                ]);
                Ok(url)
            }
            (None, None, None) => {
                let mut url = self.origin.join("/api/photo").unwrap();
                url.query_pairs_mut().append_pair("id", &item.id);
                Ok(url)
            }
            (None, None, Some(path)) if path.starts_with("/api/photo?") || path.starts_with("/api/media?") => {
                let url = self.origin.join(path).map_err(|_| invalid())?;
                let query: Vec<_> = url.query_pairs().collect();
                let has = |key: &str, value: &str| query.iter().any(|(k, v)| k == key && v == value);
                let supported = match url.path() {
                    "/api/photo" => query.len() == 1 && has("id", &item.id),
                    "/api/media" => query.len() == 2 && has("attachmentId", &item.id)
                        && query.iter().any(|(key, value)| key == "messageId" && !value.is_empty()),
                    _ => false,
                };
                if url.fragment().is_some() || !supported {
                    return Err(invalid());
                }
                Ok(url)
            }
            _ => Err(invalid()),
        }
    }
    pub(crate) fn pdf_preview_url(&self, item: &Attachment, native: bool) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Ticket { token: String, #[serde(default)] office: bool }
        let url = self.attachment_url(item)?;
        // The host may first convert an Office document, which can take a while on a cold start.
        let ticket: Ticket = self.execute(self.client.get(url).timeout(Duration::from_secs(75))
            .header("x-tot-request", "1").header("x-tot-office-viewer", "1").header("x-tot-document-preview", "1"))?;
        if ticket.token.len() != 43 || !ticket.token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("Tot returned an invalid preview address.".into());
        }
        let mut url = self.origin.clone();
        if ticket.office {
            url.set_path("/office.html");
            if native { url.set_query(Some(if crate::browser_engine::chromium_requested() { "rune" } else { "in-app" })); }
        } else { url.set_query(Some("pdf-preview")); }
        url.set_fragment(Some(&ticket.token));
        Ok(url.to_string())
    }
    pub(crate) fn attachment_bytes(&self, item: &Attachment) -> Result<Vec<u8>, String> {
        self.attachment_bytes_while(item, &|| true)
    }
    /// Like [`Host::attachment_bytes`], but stops once `wanted` turns false.
    pub(crate) fn attachment_bytes_while(&self, item: &Attachment, wanted: &dyn Fn() -> bool) -> Result<Vec<u8>, String> {
        let limit = if item.is_image() { 10 * 1024 * 1024 } else { 50 * 1024 * 1024 };
        if item.size_bytes > limit { return Err("This attachment exceeds the download limit.".into()); }
        let url = self.attachment_url(item)?;
        let published_image = url.path() == "/api/media" && item.is_image();
        let response = self.response(self.client.get(url.clone()))?;
        if published_image {
            let mime = response.headers().get("content-type").and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next());
            if !matches!(mime, Some("image/png" | "image/jpeg" | "image/gif" | "image/webp"))
                || mime != Some(item.mime_type.as_str()) {
                return Err("The host returned an unexpected image format.".into());
            }
        }
        let bytes = self.download_body(url, response, item, limit, wanted)?;
        if bytes.is_empty() || bytes.len() as u64 > limit || (item.size_bytes != 0 && bytes.len() as u64 != item.size_bytes) {
            return Err("The attachment download is incomplete.".into());
        }
        Ok(bytes)
    }
    pub(crate) fn chat_html(&self, path: &str) -> Result<String, String> {
        self.execute(self.client.get(self.origin.join("/api/workbench/chat-html").unwrap())
            .query(&[("path", path)]))
    }

    pub(crate) fn chat_media(&self, message_id: &str, src: &str, archive: bool) -> Result<(Vec<u8>, String), String> {
        use std::io::Read;
        const LIMIT: u64 = 40 * 1024 * 1024;
        let request = self.client.get(self.origin.join("/api/media").unwrap())
            .query(&[("messageId", message_id), ("src", src)]);
        let response = self.response(request)?;
        let mime = response.headers().get("content-type").and_then(|v| v.to_str().ok())
            .filter(|v| if archive { *v == "application/zip" } else {
                matches!(*v, "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/svg+xml")
            })
            .ok_or("Unsupported chat file type.")?.to_owned();
        let mut bytes = Vec::new();
        response.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|_| "The file transfer was interrupted.")?;
        if bytes.is_empty() || bytes.len() as u64 > LIMIT {
            return Err("The file is empty or exceeds the preview limit.".into());
        }
        Ok((bytes, mime))
    }
    /// A missing icon removes the cached one. A failed request leaves it available offline.
    pub fn artwork(&self, persona: bool, id: &str) -> Result<Option<(Vec<u8>, String)>, String> {
        use std::io::Read;
        let (path, key) = if persona { ("/api/act-as/picture", "id") } else { ("/api/project-icon", "projectId") };
        let request = self.client.get(self.origin.join(path).unwrap()).query(&[(key, id)]);
        let response = self.send_request(request)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND &&
            (self.instance.is_empty() || response.headers().get("x-tot-instance").and_then(|h| h.to_str().ok()) == Some(&self.instance))
        {
            return Ok(None);
        }
        let response = self.validate_response(response)?;
        let mime = response.headers().get("content-type").and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next()).filter(|s| s.starts_with("image/"))
            .ok_or("The host returned an invalid icon.")?.to_owned();
        const LIMIT: u64 = 4 * 1024 * 1024;
        let mut data = Vec::new();
        response.take(LIMIT + 1).read_to_end(&mut data).map_err(|_| "The icon could not be read.")?;
        if data.is_empty() || data.len() > LIMIT as usize {
            return Err("The host returned an invalid icon.".into());
        }
        Ok(Some((data, mime)))
    }
    pub(crate) fn project_visit_identity(&self) -> String {
        if self.instance.is_empty() {
            format!("local:{}", self.origin.origin().ascii_serialization())
        } else {
            format!("instance:{}", self.instance)
        }
    }

    pub fn set_project_pinned(&self, id: &str, pinned: bool) -> Result<bool, String> {
        if id.trim().is_empty() {
            return Err("Choose a project channel to pin.".into());
        }
        let receipt: Value = self.execute(
            self.client
                .post(self.origin.join("/api/projects/pin").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({ "id": id, "pinned": pinned })),
        )?;
        if receipt.get("ok") == Some(&Value::Bool(true))
            && let Some(confirmed) = receipt.get("pinned").and_then(Value::as_bool)
        {
            return Ok(confirmed);
        }
        Err("The host did not confirm the pin change.".into())
    }
    pub fn catalog(&self, in_flight: bool, settled_project: Option<&str>) -> Result<Catalog, String> {
        self.read_catalog(in_flight, settled_project, false, None)
    }

    pub(crate) fn read_catalog(&self, in_flight: bool, settled_project: Option<&str>, startup: bool,
        worker_revision: Option<&str>) -> Result<Catalog, String> {
        let mut url = self.origin.join("/api/act-as").unwrap();
        if in_flight { url.query_pairs_mut().append_pair("inFlight", "1"); }
        if let Some(project) = settled_project { url.query_pairs_mut().append_pair("settledProject", project); }
        let mut request = self.client.get(url);
        if startup { request = request.header("x-tot-startup", "1"); }
        else if let Some(revision) = worker_revision {
            request = request.header("x-tot-worker-revision", revision);
        }
        let mut catalog: Catalog = self.execute(request)?;
        self.window.inline_registration.store(catalog.inline_chat_window, std::sync::atomic::Ordering::Relaxed);
        for channel in &mut catalog.project_bots {
            channel.merge_team_runs();
        }
        Ok(catalog)
    }

    pub fn attention(&self) -> Result<AttentionSnapshot, AttentionError> {
        let transient = |message| AttentionError { message, clear_snapshot: false };
        let response = self.send_request(self.client.get(self.origin.join("/api/in-flight").unwrap())
            .header("accept", "application/json")
            .header(reqwest::header::ACCEPT_ENCODING, "gzip")).map_err(transient)?;
        let status = response.status().as_u16();
        let trusted = self.instance_matches(&response);
        if matches!(status, 403 | 404) && trusted {
            let mut catalog = self.catalog(true, None).map_err(|message| AttentionError {
                message, clear_snapshot: status == 403,
            })?;
            let items = catalog.unfinished_work.take()
                .ok_or_else(|| transient("This Tot host does not provide saved attention items.".into()))?;
            let mut project_ids: Vec<_> = catalog.project_bots.into_iter().filter_map(|bot| bot.project_id).collect();
            project_ids.sort();
            project_ids.dedup();
            return Ok(AttentionSnapshot { environment_id: catalog.environment_id, project_ids, items, work_plan: None });
        }
        let response = self.validate_response(response).map_err(|message| AttentionError {
            message, clear_snapshot: !trusted || matches!(status, 401 | 403),
        })?;
        Self::decode_blocking_json(response, "The host returned unreadable attention items.").map_err(transient)
    }

    pub fn manage_attention(&self, action: &str, id: &str, revision: &str, environment: &str) -> Result<AttentionReceipt, String> {
        self.execute(self.client.post(self.origin.join("/api/in-flight").unwrap())
            .header("x-tot-request", "1")
            .json(&json!({ "action": action, "id": id, "revision": revision, "environmentId": environment })))
    }
}

/// A project or persona icon decoded at the size the sidebar draws it.
pub fn decode_mark(data: Vec<u8>, mime: &str) -> Option<rune::Image> {
    let cache = rune::ImageCache::new(std::sync::Arc::new(|| {}));
    let image = cache.load_mime(data, mime, 40., 2.);
    image.wait().ok()?;
    Some(image)
}

impl Host {
    #[cfg(test)]
    pub fn history(&self, thread: Option<&str>, project: bool) -> Result<Vec<Message>, String> {
        self.history_page(thread, project, None).map(|page| page.messages)
    }
    #[cfg(test)]
    pub fn send(&self, channel: Option<&str>, text: &str, message_id: &str) -> Result<(), String> {
        self.send_with(channel, text, message_id, &[], None)
    }
    /// Sends a message with files already uploaded through [`Host::upload_attachment`], by
    /// their host ids, as the web and iPhone composers do: Tot chat takes them as `photos` on
    /// `/api/message`, a project bot on `/api/project-chat/photo-message`. The same message id and
    /// ids make a retry idempotent on the host.
    #[cfg(test)]
    pub fn send_with(
        &self,
        channel: Option<&str>,
        text: &str,
        message_id: &str,
        photos: &[String],
        reply: Option<&str>,
    ) -> Result<(), String> {
        self.send_ordered(channel, text, message_id, photos, DeliveryOptions { reply, ordered: false, after: None })
    }

    pub(crate) fn send_ordered(
        &self, channel: Option<&str>, text: &str, message_id: &str, photos: &[String],
        options: DeliveryOptions<'_>,
    ) -> Result<(), String> {
        self.send_to_thread(channel, None, text, message_id, photos, options)
    }
    pub(crate) fn send_to_thread(
        &self, channel: Option<&str>, thread: Option<&str>, text: &str, message_id: &str, photos: &[String],
        DeliveryOptions { reply, ordered, after }: DeliveryOptions<'_>,
    ) -> Result<(), String> {
        let (path, mut body) = match channel {
            Some(id) if !photos.is_empty() => (
                "/api/project-chat/photo-message",
                json!({"id":id,"messageId":message_id,"text":text,"photos":photos}),
            ),
            Some(id) => (
                "/api/project-chat/message",
                json!({"id":id,"messageId":message_id,"text":text}),
            ),
            None if !photos.is_empty() => (
                "/api/message",
                json!({"id":message_id,"text":text,"photos":photos}),
            ),
            None => (
                "/api/message",
                json!({"id":message_id,"text":text}),
            ),
        };
        if ordered {
            body["orderedDelivery"] = json!(true);
            if let Some(after) = after { body["afterMessageId"] = json!(after); }
        }
        if let Some(thread) = thread { body["threadId"] = json!(thread); }
        self.deliver_message(path, body, photos, reply, channel.is_some())
    }
    /// Explicitly address someone in the main transcript. Private project chat intentionally
    /// continues to use `/api/project-chat`, which does not record a main-thread message.
    pub fn send_addressed(
        &self, id: &str, text: &str, message_id: &str, photos: &[String], reply: Option<&str>,
    ) -> Result<(), String> {
        let mut body = json!({"id":id,"messageId":message_id,"text":text});
        let path = if photos.is_empty() {
            "/api/act-as/message"
        } else {
            body["photos"] = json!(photos);
            "/api/act-as/photo-message"
        };
        self.deliver_message(path, body, photos, reply, true)
    }
    pub fn send_persona(
        &self, id: &str, thread: Option<&str>, text: &str, message_id: &str,
        photos: &[String], DeliveryOptions { reply, ordered, after }: DeliveryOptions<'_>,
    ) -> Result<(), String> {
        let mut body = json!({"id":id,"messageId":message_id,"text":text});
        if let Some(thread) = thread { body["threadId"] = json!(thread); }
        if ordered {
            body["orderedDelivery"] = json!(true);
            if let Some(after) = after { body["afterMessageId"] = json!(after); }
        }
        let path = if photos.is_empty() { "/api/persona-chat/message" } else {
            body["photos"] = json!(photos);
            "/api/persona-chat/photo-message"
        };
        self.deliver_message(path, body, photos, reply, true)
    }
    fn deliver_message(
        &self, path: &str, mut body: Value, photos: &[String], reply: Option<&str>, confirm: bool,
    ) -> Result<(), String> {
        self.bind_chat_window(&mut body)?;
        if let Some(reply) = reply { body["replyTo"] = json!(reply); }
        let mut request = self
            .client
            .post(self.origin.join(path).unwrap())
            .header("x-tot-request", "1")
            .json(&body);
        if body["orderedDelivery"] == true {
            // A cold project may still be accepting a predecessor while our request is in flight.
            request = request.timeout(Duration::from_secs(120));
        }
        if !photos.is_empty() {
            // The host hands each file to T3 before it answers, which can outlast 15s.
            request = request.timeout(Duration::from_secs(300));
        }
        let result: Value = self.execute(request)?;
        if confirm && result.get("delivered") != Some(&Value::Bool(true)) {
            return Err("Delivery unconfirmed. Retry this message.".into());
        }
        Ok(())
    }
    /// Uploads one local file's bytes to the host's draft attachment store (`/api/photos`, the
    /// web and iPhone composers' route) and returns its record. Nothing is sent yet.
    pub fn upload_attachment(&self, path: &std::path::Path) -> Result<Attachment, String> {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "file".into());
        let mime = attachment_mime(&name);
        let size = std::fs::metadata(path)
            .map_err(|_| format!("Couldn’t read {name}."))?
            .len();
        check_attachment_size(&name, mime, size)?;
        let bytes = std::fs::read(path).map_err(|_| format!("Couldn’t read {name}."))?;
        self.upload_attachment_bytes(&name, mime, bytes)
    }
    pub(crate) fn upload_attachment_bytes(&self, name: &str, mime: &str, bytes: Vec<u8>) -> Result<Attachment, String> {
        check_attachment_size(name, mime, bytes.len() as u64)?;
        let record: Attachment = self.execute(
            self.client
                .post(self.origin.join("/api/photos").unwrap())
                .timeout(Duration::from_secs(300))
                .header("x-tot-request", "1")
                .header("content-type", mime)
                .header("x-tot-file-name", encode_uri_component(name))
                .body(bytes),
        )?;
        if record.id.is_empty() {
            return Err("The host did not confirm this attachment.".into());
        }
        Ok(record)
    }
    /// Copies a sent attachment into a new draft upload without moving its bytes through this
    /// device. `None` means the host cannot copy it, so download and upload it instead.
    pub(crate) fn copy_attachment(&self, item: &Attachment) -> Result<Option<Attachment>, String> {
        if self.attachment_url(item)?.path() != "/api/photo" { return Ok(None); }
        let response = self.send_request(
            self.client
                .post(self.origin.join("/api/photo/copy").unwrap())
                .timeout(Duration::from_secs(60))
                .header("x-tot-request", "1")
                .json(&json!({ "id": item.id })),
        )?;
        // Hosts without this route answer 404, or 401 or 403 when paired.
        if response.status().is_client_error() { return Ok(None); }
        let copy: Attachment = Self::decode_blocking_json(
            self.validate_response(response)?, "The host returned an unreadable response.",
        )?;
        if copy.id.is_empty() || copy.id == item.id {
            return Err("The host did not confirm this attachment.".into());
        }
        if item.size_bytes != 0 && copy.size_bytes != item.size_bytes {
            let _ = self.discard_attachment(&copy.id);
            return Err("The attachment copy is incomplete.".into());
        }
        Ok(Some(copy))
    }
    /// Releases a draft attachment that was removed before sending.
    pub fn discard_attachment(&self, id: &str) -> Result<(), String> {
        let _: Value = self.execute(
            self.client
                .post(self.origin.join("/api/photo/discard").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({ "id": id })),
        )?;
        Ok(())
    }
    pub(crate) fn mark_persona_reply_read(&self, thread: &str, environment: &str, reply: &str) -> Result<bool, String> {
        let receipt: Value = self.execute(self.client.post(self.origin.join("/api/persona-chat/read").unwrap())
            .header("x-tot-request", "1").json(&json!({
                "threadId":thread, "environmentId":environment, "messageId":reply,
            })))?;
        Ok(receipt["read"] == true)
    }

    pub(crate) fn worker_control_detail(&self, thread: &str) -> Result<crate::workspace_view::turn_control::WorkerDetail, String> {
        self.execute(self.client.post(self.origin.join("/api/agent/native-control").unwrap())
            .header("x-tot-request", "1").json(&json!({ "action": "read", "threadId": thread })))
    }
    pub(crate) fn send_turn_control(&self, target: &crate::workspace_view::turn_control::Target, force: bool) -> Result<bool, String> {
        let (path, mut body) = target.request();
        if force { body["stopMode"] = json!("force"); }
        let started = std::time::Instant::now();
        let result: Value = loop {
            let result: Value = self.execute(self.client.post(self.origin.join(path).unwrap())
                .header("x-tot-request", "1").json(&body))?;
            if result["status"] != "starting" { break result; }
            if started.elapsed() >= Duration::from_secs(12) {
                return Err("The host has not confirmed which run received this message. Try Stop again.".into());
            }
            std::thread::sleep(Duration::from_millis(400));
        };
        if path == "/api/agent/native-control" && ["environmentId", "threadId", "runId"]
            .into_iter().any(|key| result[key] != body[key]) {
            return Err("The host did not confirm the selected worker and run.".into());
        }
        match result["status"].as_str() {
            Some("confirmed") => Ok(true),
            Some("pending") => Ok(false),
            _ if result["ok"] == true => Ok(true),
            _ => Err("The host did not acknowledge the request.".into()),
        }
    }
    pub(crate) fn control_project_worker(&self, action: &str, environment: &str, thread: &str, run: &str) -> Result<WorkerControl, String> {
        let receipt: Value = self.execute(self.client.post(self.origin.join("/api/agent/native-control").unwrap())
            .header("x-tot-request", "1").json(&json!({
                "action": action, "environmentId": environment, "threadId": thread, "runId": run,
            })))?;
        if action == "resume" && receipt["threadId"] == thread && receipt["runId"] == run
            && receipt["status"] == "waiting-for-checkout" {
            return Ok(WorkerControl::Waiting);
        }
        let confirmed = match action {
            "pause" => receipt["runId"] == run && matches!(receipt["status"].as_str(), Some("paused" | "pausing" | "completed")),
            "resume" => receipt["runId"].as_str().is_some_and(|id| !id.is_empty()) && receipt["messageId"].is_string(),
            "settle" => receipt["runId"] == run && receipt["status"] == "confirmed",
            _ => false,
        };
        if receipt["threadId"] != thread || !confirmed {
            return Err("Tot did not confirm the selected worker action.".into());
        }
        Ok(WorkerControl::Accepted)
    }
    pub(crate) fn dismiss_worker(&self, thread_id: &str) -> Result<(), String> {
        let _: Value = self.execute(
            self.client
                .post(self.origin.join("/api/agent/dismiss").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({ "threadId": thread_id })),
        )?;
        Ok(())
    }
    #[cfg(test)]
    fn pending_inputs(&self) -> Result<Vec<PendingInputRequest>, String> {
        self.input_envelope().map(|envelope| envelope.requests)
    }
    fn input_envelope(&self) -> Result<PendingInputsEnvelope, String> {
        self.execute::<PendingInputsEnvelope>(
            self.client
                .get(self.origin.join("/api/pending-input").unwrap()),
        )
    }
    pub(crate) fn sidebar_usage(&self) -> Result<crate::workspace_view::insights::Usage, String> {
        self.execute(self.client.get(self.origin.join("/api/usage/sidebar").unwrap())
            .timeout(Duration::from_secs(60)))
    }
    pub fn coordinator_status(&self) -> Result<CoordinatorStatus, String> {
        self.execute::<CoordinatorStatus>(
            self.client
                .get(self.origin.join("/api/coordinator/status").unwrap()),
        )
    }
    pub fn decisions_snapshot(&self) -> (DecisionsSnapshot, Vec<PrivateRequest>) {
        let mut private = Vec::new();
        let pending_inputs = self.input_envelope().map(|envelope| {
            private = envelope.private_requests;
            envelope.requests
        });
        (DecisionsSnapshot { pending_inputs, coordinator: self.coordinator_status() }, private)
    }
    pub fn answer_private(&self, card: &PrivateRequest, decline: bool, username: String, value: String) -> bool {
        let generic = card.kind == "secret";
        let endpoint = if generic { "/api/secret/answer" } else { "/api/browser-sign-in/answer" };
        let action = if decline { "decline" } else if generic { "save" } else if card.handoff { "open" } else { "submit" };
        let mut input = serde_json::json!({"id":card.id, "threadId":card.thread_id, "action":action});
        if !decline && !card.handoff {
            input["secret"] = Value::String(value);
            if card.username { input["username"] = Value::String(username); }
        }
        self.execute::<Value>(self.client.post(self.origin.join(endpoint).unwrap()).json(&input))
            .is_ok_and(|reply| matches!(reply["status"].as_str(), Some("answered" | "submitted" | "declined" | "waitingForUser")))
    }
    pub fn answer_pending_input(
        &self,
        key: &str,
        schema_hash: &str,
        answers: &Value,
    ) -> Result<PendingInputReceipt, String> {
        if key.trim().is_empty() || schema_hash.trim().is_empty() || !answers.is_object() {
            return Err("Refresh the question before answering.".into());
        }
        let receipt: Value = self.execute(
            self.client
                .post(self.origin.join("/api/pending-input/answer").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({
                    "key": key,
                    "schemaHash": schema_hash,
                    "answers": answers,
                })),
        )?;
        match receipt.get("status").and_then(Value::as_str) {
            Some("answered") => match receipt.get("sequence").and_then(Value::as_i64) {
                Some(sequence) => Ok(PendingInputReceipt::Answered { sequence }),
                None => Err(
                    "The host did not confirm an answer sequence. Check the current question before retrying."
                        .into(),
                ),
            },
            Some("resolved") => Ok(PendingInputReceipt::Resolved),
            _ => Err(
                "The host returned an ambiguous confirmation. Check the current question before retrying."
                    .into(),
            ),
        }
    }
    pub fn answer_worker_permission(
        &self,
        key: &str,
        choice: ApprovalChoice,
        environment_id: &str,
        project_id: &str,
        thread_id: &str,
        run_id: &str,
    ) -> Result<CoordinatorAnswerReceipt, String> {
        if [key, environment_id, project_id, thread_id, run_id].iter().any(|id| id.trim().is_empty()) {
            return Err("Choose the exact worker permission.".into());
        }
        let receipt: Value = self.execute(
            self.client
                .post(self.origin.join("/api/worker-permission/answer").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({
                    "key": key, "decision": choice.wire_value(),
                    "environmentId": environment_id, "projectId": project_id,
                    "threadId": thread_id, "runId": run_id,
                })),
        )?;
        if receipt.get("state").and_then(Value::as_str) != Some("awaiting-provider-ack") {
            return Err("Worker permission was not confirmed. Check status before retrying.".into());
        }
        Ok(CoordinatorAnswerReceipt::AwaitingProviderAck)
    }

    pub fn answer_coordinator_approval(
        &self,
        key: &str,
        choice: ApprovalChoice,
    ) -> Result<CoordinatorAnswerReceipt, String> {
        if key.trim().is_empty() {
            return Err("Choose the exact live decision.".into());
        }
        let receipt: Value = self.execute(
            self.client
                .post(self.origin.join("/api/coordinator/answer").unwrap())
                .header("x-tot-request", "1")
                .json(&json!({
                    "key": key,
                    "decision": choice.wire_value(),
                })),
        )?;
        parse_coordinator_receipt(&receipt)
    }
    pub fn answer_coordinator_question(
        &self,
        key: &str,
        schema_hash: Option<&str>,
        answers: &Value,
    ) -> Result<CoordinatorAnswerReceipt, String> {
        if key.trim().is_empty() || !answers.is_object() {
            return Err("Choose the exact live decision.".into());
        }
        let mut payload = json!({
            "key": key,
            "answers": answers,
        });
        if let Some(hash) = schema_hash.filter(|h| !h.trim().is_empty()) {
            payload["schemaHash"] = Value::String(hash.to_owned());
        }
        let receipt: Value = self.execute(
            self.client
                .post(self.origin.join("/api/coordinator/answer").unwrap())
                .header("x-tot-request", "1")
                .json(&payload),
        )?;
        parse_coordinator_receipt(&receipt)
    }
}

fn parse_coordinator_receipt(receipt: &Value) -> Result<CoordinatorAnswerReceipt, String> {
    if receipt.get("state").and_then(Value::as_str) == Some("awaiting-provider-ack") {
        return Ok(CoordinatorAnswerReceipt::AwaitingProviderAck);
    }
    if receipt.get("ok") == Some(&Value::Bool(true)) {
        return Ok(CoordinatorAnswerReceipt::Accepted);
    }
    Err("The host returned an ambiguous decision receipt. Check status before retrying.".into())
}

/// The content type the host's attachment store expects for a file name, as a browser's
/// `File.type` gives it. Unknown kinds upload as plain bytes.
pub fn attachment_mime(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// The host's own limits (10 MiB per image, 50 MiB per file), checked before any bytes move.
pub fn check_attachment_size(name: &str, mime: &str, size: u64) -> Result<(), String> {
    const IMAGE: u64 = 10 * 1024 * 1024;
    const FILE: u64 = 50 * 1024 * 1024;
    let limit = if mime.starts_with("image/") { IMAGE } else { FILE };
    if size > limit {
        return Err(format!(
            "{name} exceeds Tot’s limit (10 MiB per image, 50 MiB per file)."
        ));
    }
    Ok(())
}

/// JavaScript's `encodeURIComponent`, which the host reverses for `x-tot-file-name`.
fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
    };
    #[test]
    fn quiet_hosts_resume_only_complete_worker_history_held_in_memory() {
        let revision = "a".repeat(64);
        let mut catalog: Catalog = serde_json::from_value(serde_json::json!({
            "environmentId":"env", "activityWorkersCurrent":true, "workerRevision":revision,
            "projectBots":[{"name":"Notes","id":"notes","settledWorkers":[]}]
        })).unwrap();
        assert_eq!(catalog.resumable_worker_revision(), Some(revision.as_str()));
        let saved = serde_json::to_value(&catalog).unwrap();
        assert!(saved.get("workerRevision").is_none());
        catalog.project_bots[0].settled_workers = None;
        assert_eq!(catalog.resumable_worker_revision(), None);
        catalog.project_bots[0].settled_workers = Some(Default::default());
        catalog.activity_workers_current = Some(false);
        assert_eq!(catalog.resumable_worker_revision(), None);
    }

    #[test]
    fn finished_worker_revision_vouches_only_for_the_rows_it_came_with() {
        let (inventory, history) = ("a".repeat(64), "b".repeat(64));
        let read = |inventory: &str, history: &str, settled: Value| -> Catalog { serde_json::from_value(json!({
            "environmentId":"env", "activityWorkersCurrent":true, "workerRevision":inventory, "workerHistoryRevision":history,
            "projectBots":[{"name":"Notes","id":"notes","projectId":"repo","threadId":"lead","settledWorkers":settled}]
        })).unwrap() };
        let held = read(&inventory, &history, json!([{"threadId":"done","title":"Done"}]));
        assert_eq!(held.resumable_worker_revision(), Some(history.as_str()));
        assert!(serde_json::to_value(&held).unwrap().get("workerHistoryRevision").is_none());
        for bad in ["", "short", &"z".repeat(64)] {
            assert_eq!(read(&inventory, bad, json!([])).resumable_worker_revision(), Some(inventory.as_str()));
        }

        let next = "c".repeat(64);
        let mut same = read(&next, &history, Value::Null);
        assert_eq!(same.resumable_worker_revision(), None, "rows are not in memory yet");
        same.keep_settled_workers(&held);
        assert_eq!(same.project_bots[0].settled_workers()[0].thread_id, "done");
        assert_eq!(same.resumable_worker_revision(), Some(history.as_str()));

        // Rows kept under another revision stay visible but cannot be resumed as exact.
        let mut other = read(&next, &"d".repeat(64), Value::Null);
        other.keep_settled_workers(&held);
        assert_eq!(other.project_bots[0].settled_workers().len(), 1);
        assert_eq!(other.worker_history_revision, None);

        for field in ["environment", "project", "thread"] {
            let mut moved = read(&next, &history, Value::Null);
            match field {
                "environment" => moved.environment_id = Some("other".into()),
                "project" => moved.project_bots[0].project_id = Some("other".into()),
                _ => moved.project_bots[0].thread_id = Some("other".into()),
            }
            moved.keep_settled_workers(&held);
            assert_eq!(moved.resumable_worker_revision(), None, "{field}");
        }
    }

    #[test]
    fn omitted_finished_workers_are_shared_only_with_the_exact_project_conversation() {
        let read = |env: Option<&str>, rows: Value| -> Catalog {
            serde_json::from_value(json!({ "environmentId":env, "projectBots":rows })).unwrap()
        };
        let row = |id: &str, repo: Option<&str>, lead: Option<&str>, settled: Value| json!({
            "id":id, "name":id, "projectId":repo, "threadId":lead, "settledWorkers":settled
        });
        let done = |ids: &[&str]| ids.iter().map(|id| json!({"threadId":id,"title":id})).collect::<Value>();
        let held = read(Some("env"), json!([
            row("a", Some("repo"), Some("lead"), done(&["a1", "a2"])),
            row("b", Some("repo"), Some("lead"), done(&["b1"])),
            row("b", Some("repo"), Some("lead"), done(&["duplicate"])),
            row("unread", None, None, Value::Null),
            row("unread", None, None, done(&["later"])),
            row("loose", None, None, done(&["l1"])),
        ]));
        let omitted = json!([
            row("loose", None, None, Value::Null),
            row("b", Some("repo"), Some("lead"), Value::Null),
            row("b", Some("repo"), Some("lead"), Value::Null),
            row("unread", None, None, Value::Null),
            row("new", Some("repo"), Some("lead"), Value::Null),
            row("a", Some("other"), Some("lead"), Value::Null),
            row("a", Some("repo"), Some("other"), Value::Null),
            row("a", Some("repo"), None, Value::Null),
            row("a", None, Some("lead"), Value::Null),
            row("a", Some("repo"), Some("lead"), json!([])),
            row("a", Some("repo"), Some("lead"), done(&["a3"])),
            row("a", Some("repo"), Some("lead"), Value::Null),
        ]);
        let mut next = read(Some("env"), omitted);
        next.keep_settled_workers(&held);
        let ids: Vec<_> = next.project_bots.iter().map(|p| p.settled_workers.as_ref()
            .map(|rows| rows.iter().map(|w| w.thread_id.as_str()).collect::<Vec<_>>())).collect();
        assert_eq!(ids, [
            Some(vec!["l1"]), Some(vec!["b1"]), Some(vec!["b1"]), None, None, None, None, None, None,
            Some(vec![]), Some(vec!["a3"]), Some(vec!["a1", "a2"]),
        ]);
        let rows = held.project_bots[0].settled_workers.as_ref().unwrap();
        assert!(std::sync::Arc::ptr_eq(rows, next.project_bots[11].settled_workers.as_ref().unwrap()));
        // Replaced catalogs release their share, so nothing keeps finished workers alive.
        let released = std::sync::Arc::downgrade(rows);
        drop(held);
        assert!(released.upgrade().is_some());
        drop(next);
        assert!(released.upgrade().is_none());

        for (before, after) in [(Some("env"), Some("other")), (Some("env"), None), (None, Some("env")), (None, None)] {
            let held = read(before, json!([row("a", Some("repo"), Some("lead"), done(&["a1"]))]));
            let mut next = read(after, json!([row("a", Some("repo"), Some("lead"), Value::Null)]));
            next.keep_settled_workers(&held);
            assert!(next.project_bots[0].settled_workers.is_none(), "{before:?} to {after:?}");
        }
    }

    #[test]
    fn in_flight_legacy_attention_falls_back_without_requesting_settled_workers() {
        for unsupported in ["403 Forbidden", "404 Not Found"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let fixture = thread::spawn(move || {
                let catalog = r#"{"environmentId":"env","projectBots":[{"id":"bot","projectId":"repo","name":"Project"}],"unfinishedWork":[{"id":"item","title":"Saved blocker","status":"Blocked","reason":"Fixture","projectId":"repo"}]}"#;
                for (path, status, body) in [
                    ("/api/in-flight", unsupported, "{}"),
                    ("/api/act-as?inFlight=1", "200 OK", catalog),
                ] {
                    let (mut socket, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert_eq!(line, format!("GET {path} HTTP/1.1\r\n"));
                    loop {
                        line.clear();
                        reader.read_line(&mut line).unwrap();
                        if line.trim().is_empty() { break; }
                    }
                    write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                }
            });
            let host = Host::new(Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
            let snapshot = host.attention().unwrap_or_else(|err| panic!("{}", err.message));
            assert_eq!(snapshot.environment_id.as_deref(), Some("env"));
            assert_eq!(snapshot.project_ids, ["repo"]);
            assert_eq!(snapshot.items[0].title, "Saved blocker");
            assert!(snapshot.items[0].controls.is_none());
            fixture.join().unwrap();
        }
    }

    #[test]
    fn image_attachment_routes_stay_on_the_host_and_require_exact_ids() {
        let host = Host::new(Connection {
            endpoint: "http://127.0.0.1:1".into(), instance_id: String::new(), access_token: String::new(),
        }, None).unwrap();
        let attachment = |url: &str| serde_json::from_value::<Attachment>(json!({
            "id":"result", "type":"image", "mimeType":"image/png", "url":url,
        })).unwrap();

        let published = host.attachment_url(&attachment("/api/media?messageId=reply%3A1&attachmentId=result")).unwrap();
        assert_eq!(published.as_str(), "http://127.0.0.1:1/api/media?messageId=reply%3A1&attachmentId=result");
        assert_eq!(host.attachment_url(&attachment("/api/photo?id=result")).unwrap().path(), "/api/photo");
        for invalid in [
            "https://other.example/api/media?messageId=reply&attachmentId=result",
            "//other.example/api/media?messageId=reply&attachmentId=result",
            "/api/messages?messageId=reply&attachmentId=result",
            "/api/media?messageId=&attachmentId=result",
            "/api/media?messageId=reply&attachmentId=other",
            "/api/media?messageId=reply&messageId=other&attachmentId=result",
            "/api/media?src=/tmp/result.png&attachmentId=result",
            "/api/photo?id=other",
        ] {
            assert!(host.attachment_url(&attachment(invalid)).is_err(), "{invalid}");
        }
    }

    #[test]
    fn project_channels_read_their_thread_and_deliver_to_the_same_bot() {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let fixture = thread::spawn(move || {
            let mut window_key = None;
            for (method, path, reply) in [
                (
                    "GET",
                    "/api/act-as",
                    r#"{"inlineChatWindow":true,"projectBots":[{"id":"bot-golf","name":"Daily Golf","threadId":"golf","workers":[{"threadId":"ui","title":"Interface","status":"running"}]}]}"#,
                ),
                (
                    "GET",
                    "/api/agent?threadId=golf&view=messages&window=recent",
                    r#"{"items":[{"type":"assistant_message","text":"Ready"}],"historyBefore":3}"#,
                ),
                (
                    "GET",
                    "/api/agent?threadId=golf&view=messages&beforePosition=3",
                    r#"{"items":[{"type":"user_message","text":"First","itemId":"project-item","messageId":"project-message","photos":[{"id":"notes","type":"file","name":"Notes.txt","mimeType":"text/plain","sizeBytes":3,"threadId":"golf","itemId":"project-item"}]}],"historyBefore":null}"#,
                ),
                ("GET", "/api/agent?threadId=golf&itemId=project-item&attachmentId=notes", "abc"),
                ("POST", "/api/message", r#"{"status":"sending"}"#),
                ("POST", "/api/project-chat/message", r#"{"delivered":true}"#),
                ("POST", "/api/act-as/message", r#"{"delivered":true}"#),
                ("POST", "/api/act-as/photo-message", r#"{"delivered":true}"#),
                ("POST", "/api/act-as/message", r#"{"accepted":true}"#),
                (
                    "GET",
                    "/api/messages?limit=10&view=native",
                    r#"{"messages":[{"role":"assistant","text":"Main thread"}],"hasOlder":true,"cursor":"a/b"}"#,
                ),
                (
                    "GET",
                    "/api/messages?limit=50&view=native&before=a%2Fb",
                    r#"{"messages":[{"role":"user","text":"Earlier"}],"hasOlder":false}"#,
                ),
            ] {
                let (mut socket, _) = server.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                assert_eq!(header, format!("{method} {path} HTTP/1.1\r\n"));
                let mut length = 0;
                let mut approved_origin = false;
                loop {
                    header.clear();
                    reader.read_line(&mut header).unwrap();
                    if header == "\r\n" {
                        break;
                    }
                    approved_origin |= header
                        .trim()
                        .eq_ignore_ascii_case("origin: https://controller.example");
                    if let Some(value) = header.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        length = value.trim().parse().unwrap();
                    }
                }
                assert!(approved_origin);
                if method == "POST" {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let payload: Value = serde_json::from_slice(&body).unwrap();
                    let window = &payload["chatWindow"];
                    assert_eq!(window["browserClientId"], "my-browser");
                    let key = window["windowKey"].as_str().unwrap();
                    assert!(uuid::Uuid::parse_str(key).is_ok());
                    assert_eq!(window_key.get_or_insert_with(|| key.to_owned()), key);
                    assert!(payload.get("clientToken").is_none());
                    match path {
                        "/api/message" => assert_eq!(payload["text"], "Hello Tot"),
                        "/api/project-chat/message" => {
                            assert_eq!(payload["id"], "bot-golf");
                            assert_eq!(payload["text"], "How is the build?");
                            assert_eq!(payload["messageId"], "fixture-message-id");
                        }
                        "/api/act-as/photo-message" => {
                            assert_eq!(payload["id"], "editor");
                            assert_eq!(payload["photos"], json!(["file-a", "file-b"]));
                            assert_eq!(payload["replyTo"], "original-reply");
                            assert_eq!(payload["messageId"], "addressed-photo-id");
                        }
                        _ => {
                            assert_eq!(payload["id"], "bot-golf");
                            assert_eq!(payload["text"], "How is the build in main?");
                            assert_eq!(payload["messageId"], "addressed-project-id");
                        }
                    }
                }
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",reply.len(),reply).unwrap();
            }
        });
        let host = Host::new(
            Connection {
                endpoint,
                instance_id: String::new(),
                access_token: String::new(),
            },
            Some("https://Controller.Example:443/"),
        )
        .unwrap();
        let channels = host.catalog(false, None).unwrap().project_bots;
        assert_eq!(channels[0].workers[0].title, "Interface");
        let thread = channels[0].thread_id.as_deref();
        let recent = host.history_page(thread, true, None).unwrap();
        assert_eq!(recent.messages[0].text, "Ready");
        let earlier = host.history_page(thread, true, recent.older.as_ref()).unwrap();
        assert_eq!(earlier.messages[0].text, "First");
        assert_eq!(earlier.messages[0].delivery_id.as_deref(), Some("project-message"));
        assert_eq!(host.attachment_bytes(&earlier.messages[0].photos[0]).unwrap(), b"abc");
        assert!(earlier.older.is_none());
        host.set_window_context(work_window::WindowContext {
            native_preview: true, visible: true, browser_id: Some("my-browser".into()), ..Default::default()
        });
        host.send(None, "Hello Tot", "main-window-send-id").unwrap();
        host.send(
            Some(&channels[0].id),
            "How is the build?",
            "fixture-message-id",
        )
        .unwrap();
        host.send_addressed(&channels[0].id, "How is the build in main?", "addressed-project-id", &[], None).unwrap();
        host.send_addressed("editor", "Review these attachments.", "addressed-photo-id", &["file-a".into(), "file-b".into()], Some("original-reply")).unwrap();
        assert!(host.send_addressed(&channels[0].id, "How is the build in main?", "addressed-project-id", &[], None).is_err());
        let recent = host.history_page(None, false, None).unwrap();
        assert_eq!(recent.messages[0].text, "Main thread");
        let earlier = host.history_page(None, false, recent.older.as_ref()).unwrap();
        assert_eq!(earlier.messages[0].text, "Earlier");
        assert!(earlier.older.is_none());
        fixture.join().unwrap();
    }

    #[test]
    fn decision_apis_verify_exact_payloads_and_reject_ambiguous_receipts() {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let fixture = thread::spawn(move || {
            for (method, path, status, reply, check_body) in [
                (
                    "GET",
                    "/api/pending-input",
                    "200 OK",
                    r#"{"requests":[{"key":"k1","environmentId":"env-1","threadId":"thr-1","requestId":"req-1","title":"Pick branch","schemaHash":"hash-1","status":"pending","questions":[{"id":"q1","header":"Branch","question":"Which branch?","options":[{"label":"Main","value":"main"}]}]}]}"#,
                    None::<(&str, &str)>,
                ),
                (
                    "POST",
                    "/api/pending-input/answer",
                    "200 OK",
                    r#"{"status":"answered","sequence":42}"#,
                    Some(("schemaHash", "hash-1")),
                ),
                (
                    "POST",
                    "/api/pending-input/answer",
                    "200 OK",
                    r#"{"status":"answered"}"#,
                    None,
                ),
                (
                    "GET",
                    "/api/coordinator/status",
                    "200 OK",
                    r#"{"backend":"tot-t3","session":{"id":"s1","state":"waiting","environmentId":"env-1","threadId":"coord-1","activeRunId":"run-9"},"pending":[{"key":"perm-1","kind":"permission","status":"pending","live":true,"summary":"Run deploy check"}]}"#,
                    None,
                ),
                (
                    "POST",
                    "/api/coordinator/answer",
                    "200 OK",
                    r#"{"state":"awaiting-provider-ack"}"#,
                    Some(("decision", "accept")),
                ),
                (
                    "POST",
                    "/api/coordinator/answer",
                    "200 OK",
                    r#"{"state":"maybe"}"#,
                    None,
                ),
            ] {
                let (mut socket, _) = server.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
                assert_eq!(first, format!("{method} {path} HTTP/1.1\r\n"));
                let mut length = 0usize;
                let mut line = String::new();
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = v.trim().parse().unwrap();
                    }
                }
                if method == "POST" {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let payload: Value = serde_json::from_slice(&body).unwrap();
                    if let Some((field, expected)) = check_body {
                        assert_eq!(payload[field].as_str(), Some(expected));
                    }
                }
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        });

        let host = Host::new(
            Connection {
                endpoint,
                instance_id: String::new(),
                access_token: String::new(),
            },
            None,
        )
        .unwrap();

        let pending = host.pending_inputs().unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].request_id.as_deref(), Some("req-1"));
        assert_eq!(
            host.answer_pending_input("k1", "hash-1", &json!({"q1": "main"}))
                .unwrap(),
            PendingInputReceipt::Answered { sequence: 42 }
        );
        assert!(
            host.answer_pending_input("k1", "hash-1", &json!({"q1": "main"}))
                .is_err()
        );

        let coord = host.coordinator_status().unwrap();
        assert_eq!(coord.pending.len(), 1);
        assert_eq!(coord.pending[0].key, "perm-1");
        assert_eq!(
            host.answer_coordinator_approval("perm-1", ApprovalChoice::AcceptOnce)
                .unwrap(),
            CoordinatorAnswerReceipt::AwaitingProviderAck
        );
        assert!(
            host.answer_coordinator_approval("perm-1", ApprovalChoice::Decline)
                .is_err()
        );
        fixture.join().unwrap();
    }
}

pub(crate) enum WorkerControl { Accepted, Waiting }
