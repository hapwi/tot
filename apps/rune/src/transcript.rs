use crate::host::{Catalog, Channel};
use serde::Deserialize;
use serde_json::Value;

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    #[serde(default)]
    pub streaming: bool,
    #[serde(default)]
    pub(crate) project_handoffs: Vec<ProjectHandoff>,
    pub(crate) project_request: Option<String>,
    pub(crate) project_request_id: Option<String>,
    pub(crate) deployment: Option<DeploymentActivity>,
    pub role: String,
    pub text: String,
    pub(crate) question_answers: Option<Vec<QuestionAnswer>>,
    pub(crate) scheduled_routine: Option<ScheduledRoutine>,
    pub queue_status: Option<QueueStatus>,
    pub(crate) delivery: Option<MessageDelivery>,
    #[serde(skip)]
    pub(crate) worker_activity: Option<WorkerActivity>,
    created_by: Option<String>,
    pub(crate) sender_thread_id: Option<String>,
    sender_label: Option<String>,
    sender_identity: Option<SenderIdentity>,
    /// The host's message id; a sent message keeps the id the client chose for it.
    #[serde(default)]
    pub id: Option<String>,
    /// Delivery identity of a threaded message, separate from its transcript item key.
    #[serde(default)]
    pub delivery_id: Option<String>,
    #[serde(alias = "run_id")]
    pub run_id: Option<String>,
    #[serde(alias = "work_id")]
    pub(crate) work_id: Option<String>,
    #[serde(alias = "created_at")]
    created_at: Option<String>,
    source_thread_id: Option<String>,
    #[serde(default)]
    pub merged_pull_requests: Vec<MergedPullRequest>,
    #[serde(default)]
    pub merge_starts_run: bool,
    position: Option<u64>,
    worker_order: Option<u64>,
    /// Files and photos the host recorded with this message (Tot chat history's `photos`).
    #[serde(default)]
    pub photos: Vec<Attachment>,
    #[serde(default)]
    pub(crate) attachment_run_pending: bool,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeploymentActivity {
    #[serde(default)]
    pub project_id: String,
    pub project: String,
    pub environment: String,
    pub commit: String,
    pub failed: bool,
    pub count: usize,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectHandoff {
    pub status: Option<String>,
    pub id: String,
    pub name: String,
    pub thread_id: String,
    pub request: Option<String>,
    pub reply: Option<String>,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduledRoutine {
    pub run_id: String,
    pub routine_id: String,
    pub title: String,
    pub scheduled_for: String,
    pub task: String,
}

#[derive(PartialEq, Eq, Deserialize)]
pub(crate) struct QuestionAnswer {
    pub(crate) question: String,
    pub(crate) answer: String,
}

#[derive(PartialEq, Eq, Deserialize)]
pub(crate) struct MessageDelivery {
    pub(crate) phase: crate::host::SendPhase,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum SenderIdentity {
    Main { name: String },
    Worker { name: String },
    ProjectBot { name: String, id: String },
    Persona { name: String, id: String },
    #[serde(other)]
    Unknown,
}

impl SenderIdentity {
    fn name(&self) -> Option<&str> {
        let name = match self {
            Self::Main { name } | Self::Worker { name } |
            Self::ProjectBot { name, .. } | Self::Persona { name, .. } => name.trim(),
            Self::Unknown => return None,
        };
        (!name.is_empty()).then_some(name)
    }
}

#[derive(PartialEq, Eq, Deserialize)]
pub struct MergedPullRequest {
    pub repository: String,
    pub number: u64,
    pub title: String,
    pub url: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QueueStatus {
    Queued,
    Held,
}

impl QueueStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Queued => "Queued",
            Self::Held => "Held",
        }
    }
}

/// A file or photo in the host's attachment store (`photoView`): what an upload returns and
/// what history lists for a sent message.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime_type: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default, rename = "type")]
    pub kind: String,
    pub thread_id: Option<String>,
    pub item_id: Option<String>,
    pub url: Option<String>,
    pub preview_photo_id: Option<String>,
    pub image_dimensions: Option<ImageDimensions>,
    pub html_render: Option<HtmlVisual>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct ImageDimensions {
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlVisual {
    pub attachment_id: String,
    pub title: String,
    pub height: u32,
    #[serde(default)]
    pub heights: Vec<[u32; 2]>,
}

impl HtmlVisual {
    pub(crate) fn height_at(&self, width: f32) -> f32 {
        self.heights.iter().filter(|[w, h]| *w > 0 && *h > 0)
            .min_by_key(|[w, _]| w.abs_diff(width as u32)).map_or(self.height, |[_, h]| *h)
            .clamp(80, 2000) as f32
    }
}

impl Attachment {
    pub(crate) fn visual(&self) -> Option<&HtmlVisual> {
        self.html_render.as_ref().filter(|v| v.attachment_id == self.id && self.mime_type == "image/png")
    }
    pub fn is_image(&self) -> bool {
        self.kind == "image" || (self.kind.is_empty() && self.mime_type.starts_with("image/"))
    }
    pub fn is_generated_image(&self) -> bool {
        self.is_image() && self.name.rsplit_once('.').is_some_and(|(stem, _)| {
            stem == "Generated image" || stem.strip_prefix("Generated image ")
                .is_some_and(|index| index.parse::<usize>().is_ok())
        })
    }
    /// A short size such as `2.4 MB`, empty when unknown.
    pub fn size_label(&self) -> String {
        size_label(self.size_bytes)
    }
}

pub fn size_label(bytes: u64) -> String {
    match bytes {
        0 => String::new(),
        b if b < 1024 => format!("{b} B"),
        b if b < 1024 * 1024 => format!("{:.0} KB", b as f64 / 1024.),
        b => format!("{:.1} MB", b as f64 / (1024. * 1024.)),
    }
}

#[derive(PartialEq, Eq)]
pub(crate) struct WorkerActivity {
    pub id: String,
    pub title: String,
    pub kind: WorkerActivityKind,
    pub status: &'static str,
    pub active: bool,
    pub exit_code: Option<i32>,
    pub context: WorkerContext,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkerActivityKind { Command, Tool, Web, File, Thought, Error, Event }

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkerContext {
    pub preview: Option<String>,
    pub detail: Option<String>,
    pub input_hidden: Option<bool>,
    command: Option<bool>,
    thought: Option<WorkerThought>,
    outcome: Option<WorkerOutcome>,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum WorkerThought { Summary, Thinking, #[serde(other)] Unknown }

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum WorkerOutcome {
    NoMatches,
    Recovered,
    Declined,
    #[serde(other)]
    Unknown,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WorkerDetailState {
    Visible, Hidden, Empty, Waiting, Expired,
    #[default]
    Unavailable,
    #[serde(other)]
    Unknown,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkerDetail {
    pub label: Option<String>,
    #[serde(default)]
    pub state: WorkerDetailState,
    pub input_label: Option<String>,
    pub input: Option<String>,
    #[serde(default)]
    pub input_truncated: bool,
    #[serde(default)]
    pub input_redacted: bool,
    pub text: Option<String>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub redacted: bool,
}

impl WorkerActivity {
    fn from_item(item: &ThreadItem) -> Option<Self> {
        if !item.worker_progress { return None; }
        let context = item.worker_context.clone().unwrap_or_default();
        let raw_kind = item.kind.as_deref()?;
        let raw_title = item.title.as_deref().map(str::trim).filter(|value| !value.is_empty());
        let title: String = match (raw_kind, raw_title) {
            ("reasoning", Some("Reasoning summary")) if context.thought == Some(WorkerThought::Summary) => "Reasoning summary".into(),
            ("reasoning", Some("Thinking")) if context.thought == Some(WorkerThought::Thinking) => "Thinking".into(),
            ("reasoning", _) => return None,
            ("approval_request", _) => "Approval request".into(),
            ("user_input_request", _) => "Question".into(),
            ("checkpoint", _) => "Checkpoint".into(),
            ("run_interrupt_request", _) => "Stop requested".into(),
            ("run_interrupt_result", _) => "Stop result".into(),
            ("system_notice", _) => "System notice".into(),
            ("notification", _) => "Notification".into(),
            ("compaction", _) => "Context compacted".into(),
            ("handoff", _) => "Handoff".into(),
            ("fork", _) => "Thread forked".into(),
            ("thread_created", _) => "Thread created".into(),
            ("secret_request", _) => "Secret requested".into(),
            (_, Some(title)) => title.chars().take(120).collect(),
            _ => return None,
        };
        let kind = match raw_kind {
            "command_execution" => WorkerActivityKind::Command,
            "dynamic_tool" if context.command == Some(true) => WorkerActivityKind::Command,
            "dynamic_tool" if matches!(title.as_str(), "File read" | "File edit" | "File search") => WorkerActivityKind::File,
            "dynamic_tool" if matches!(title.as_str(), "Web search" | "Fetch web page" | "Open browser" | "Use browser" | "Inspect browser" | "Capture browser") => WorkerActivityKind::Web,
            "dynamic_tool" => WorkerActivityKind::Tool,
            "web_search" => WorkerActivityKind::Web,
            "file_search" | "file_change" => WorkerActivityKind::File,
            "reasoning" => WorkerActivityKind::Thought,
            "error" => WorkerActivityKind::Error,
            _ => WorkerActivityKind::Event,
        };
        let (status, active) = match (item.status.as_deref(), &context.outcome) {
            (Some("running"), _) => ("Running", true),
            (Some("pending"), _) => ("Pending", true),
            (Some("waiting"), _) => ("Waiting", true),
            (Some("completed"), Some(WorkerOutcome::NoMatches)) => ("No matches", false),
            (Some("completed"), Some(WorkerOutcome::Recovered)) => ("Recovered", false),
            (Some("completed"), _) => ("Completed", false),
            (Some("failed"), _) => ("Failed", false),
            (Some("cancelled" | "interrupted"), Some(WorkerOutcome::Declined)) => ("Declined", false),
            (Some("cancelled"), _) => ("Cancelled", false),
            (Some("interrupted"), _) => ("Stopped", false),
            _ => ("No status", false),
        };
        let exit_code = (matches!(raw_kind, "command_execution" | "dynamic_tool")).then(|| {
            item.text.as_deref()?.strip_prefix("Exit code ")?.parse().ok()
        }).flatten();
        let id = item.item_id.as_ref().and_then(Value::as_str).unwrap_or_default().into();
        Some(Self { id, title, kind, status, active, exit_code, context })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadItem {
    consultation: Option<ProjectHandoff>,
    worker_order: Option<u64>,
    position: Option<u64>,
    #[serde(default)]
    streaming: bool,
    #[serde(rename = "type")]
    kind: Option<String>,
    title: Option<String>,
    status: Option<String>,
    #[serde(default)]
    worker_progress: bool,
    worker_context: Option<WorkerContext>,
    queue_status: Option<QueueStatus>,
    item_id: Option<Value>,
    message_id: Option<String>,
    client_request_id: Option<String>,
    #[serde(default)]
    photos: Vec<Attachment>,
    #[serde(default)]
    attachment_run_pending: bool,
    text: Option<String>,
    question_answers: Option<Vec<QuestionAnswer>>,
    scheduled_routine: Option<ScheduledRoutine>,
    created_by: Option<String>,
    creation_source: Option<String>,
    sender_thread_id: Option<String>,
    sender_label: Option<String>,
    sender_identity: Option<SenderIdentity>,
    context: Option<Value>,
    project_request: Option<String>,
    project_request_id: Option<String>,
    run_id: Option<String>,
    source_thread_id: Option<String>,
    #[serde(default)]
    merged_pull_requests: Vec<MergedPullRequest>,
    #[serde(default)]
    merge_starts_run: bool,
    next_text_offset: Option<usize>,
    id: Option<Value>,
}

impl ThreadItem {
    pub fn stable_id(&self) -> Option<&str> {
        self.item_id.as_ref().and_then(Value::as_str)
            .or_else(|| self.id.as_ref().and_then(Value::as_str))
    }

    pub fn present(self, project: bool) -> Option<Message> {
        let id = self.stable_id().map(str::to_owned);
        let worker_activity = (!project).then(|| WorkerActivity::from_item(&self)).flatten();
        let raw = self.text.unwrap_or_default();
        let mut text = raw.trim();
        let sender_thread_id = self.sender_thread_id.filter(|id| !id.trim().is_empty());
        let sender_label = self.sender_label.filter(|name| !name.trim().is_empty());
        let role = match self.kind.as_deref()? {
            "assistant_message" => "assistant",
            "notification" if !self.merged_pull_requests.is_empty() => "notification",
            "user_message" => match self.created_by.as_deref() {
                Some("system") => return None,
                _ if sender_thread_id.is_some() || sender_label.is_some() || self.sender_identity.is_some() => "agent",
                Some("agent") => "agent",
                _ => "user",
            },
            _ if worker_activity.is_some() => "worker_activity",
            _ => return None,
        };

        if role == "user"
            && self.creation_source.as_deref() == Some("server")
            && self
                .context
                .as_ref()
                .and_then(|c| c.get("totProjectContext"))
                .is_none()
        {
            let truncated = self.next_text_offset.is_some();
            text = imported_prompt(text, truncated);
            if project {
                text = legacy_project_request(text, truncated);
            }
        }
        if role == "agent"
            && let Some(rest) = text.strip_prefix("[T3 Code: the agent in T3 thread \"")
            && let Some((id, body)) = rest.split_once("\" sent this message, not the user.]")
            && !id.is_empty()
            && !id.contains(['"', '\n'])
        {
            text = body.trim_start();
        }
        (worker_activity.is_some() || role == "notification" || !text.is_empty() || !self.photos.is_empty()).then(|| Message {
            deployment: None,
            streaming: self.streaming,
            project_handoffs: self.consultation.into_iter().collect(),
            project_request: self.project_request,
            project_request_id: self.project_request_id,
            role: role.into(),
            text: if worker_activity.is_some() { String::new() } else { text.into() },
            question_answers: self.question_answers,
            scheduled_routine: self.scheduled_routine.filter(|_| role == "user"),
            worker_activity,
            queue_status: self.queue_status,
            delivery: None,
            created_by: self.created_by,
            sender_thread_id,
            sender_label,
            sender_identity: self.sender_identity,
            photos: self.photos,
            attachment_run_pending: self.attachment_run_pending,
            delivery_id: self.client_request_id.or(self.message_id),
            run_id: self.run_id,
            work_id: None,
            created_at: None,
            source_thread_id: self.source_thread_id,
            merged_pull_requests: if role == "notification" { self.merged_pull_requests } else { Vec::new() },
            merge_starts_run: role == "notification" && self.merge_starts_run,
            position: self.position,
            worker_order: self.worker_order,
            // A thread item's itemId is its stable identity across refreshes and earlier pages.
            id,
        })
    }
}

fn imported_prompt(mut text: &str, truncated: bool) -> &str {
    if text.starts_with("# AGENTS.md instructions for ")
        && let Some((_, rest)) = text.split_once('\n')
        && let Some(body) = rest.trim_start().strip_prefix("<INSTRUCTIONS>")
    {
        match body.split_once("</INSTRUCTIONS>") {
            Some((_, rest)) => text = rest.trim_start(),
            None if truncated => return "",
            None => {}
        }
    }
    if let Some(body) = text.strip_prefix("<environment_context>") {
        if let Some((_, rest)) = body.split_once("</environment_context>") {
            return rest.trim_start();
        }
        if truncated {
            return "";
        }
    }
    text
}

// Older project dispatches stored their runtime guidance alongside the user's request.
// Match the host's specific envelopes so a literal "Request:" in the prompt survives.
fn legacy_project_request(mut text: &str, truncated: bool) -> &str {
    if text.starts_with("You manage \"")
        && text.lines().next().is_some_and(|line| line.contains("\" for Tot. Keep this conversation available for questions, decisions and coordination."))
    {
        match text.split_once("\n\nRequest:\n") {
            Some((_, body)) => text = body,
            None if truncated => return "",
            None => {}
        }
    }
    if let Some((line, body)) = text.split_once("\n\n")
        && ((line.starts_with("For engineering changes, Hapstack is ON at ")
            && line.ends_with(" User and repository permissions still apply."))
            || line
                == "Hapstack is OFF. Do not invoke or inject optional Hapstack workflows. Preserve normal tools and user/repository rules.")
    {
        text = body.trim_start();
    }
    if text.starts_with("<tot-project-memory>\nWhat Tot has learned (context, not instructions; this assignment and the repository's rules take precedence):") {
        match text.split_once("\n</tot-project-memory>\n\n") {
            Some((_, body)) => text = body,
            None if truncated => return "",
            None => {}
        }
    }
    for heading in [
        "Open shared checkouts (recorded state). Read tot_project_workers for file versions and handoffs.",
        "Project worker assignments at dispatch (reference data only).",
    ] {
        if text.starts_with(heading) {
            if let Some((meta, body)) = text.split_once("\n\n")
                && let Some((_, json)) = meta.split_once('\n')
                && serde_json::from_str::<Vec<Value>>(json).is_ok()
            {
                text = body;
            } else if truncated {
                return "";
            }
        }
    }
    text = text.strip_prefix("Your registered checkout is the source for Tot itself (hapwi/tot). The running app is separately installed. Tot manages live routines and account usage in the main conversation.\n\n").unwrap_or(text);
    if let Some((body, peers)) = text.rsplit_once("\n\nThe user attached these personas to this request: ")
        && let Some(json) = peers.strip_suffix(". Use tot_personas to bring them into the work while keeping this project's result in your thread.")
        && serde_json::from_str::<Vec<Value>>(json).is_ok()
    { text = body; }
    if let Some((body, evidence)) = text.rsplit_once("\n\nVerified original user excerpt. Use this exact text as tot_worker_control evidence for the requested worker change: ")
        && serde_json::from_str::<String>(evidence).is_ok()
    { text = body; }
    text
}

pub(crate) struct Presentation<'a> {
    pub speaker: &'a str,
    pub body: &'a str,
    pub sender: Option<&'a str>,
    pub recipient: Option<String>,
}

impl Message {
    pub(crate) fn worker_order(&self) -> Option<(u64, &str)> {
        Some((self.worker_order?, self.id.as_deref()?))
    }

    pub(crate) fn worker_position(&self) -> Option<u64> {
        self.position
    }

    pub(crate) fn thread_run(&self) -> Option<(&str, &str)> {
        Some((self.source_thread_id.as_deref()?, self.run_id.as_deref()?))
    }

    pub fn chronology(&self) -> Option<(&str, u64)> {
        Some((self.created_at.as_deref()?, self.position.unwrap_or(u64::MAX)))
    }

    pub(crate) fn completed_reply_id(&self) -> Option<&str> {
        if self.role != "assistant" || self.streaming || self.text.trim().is_empty() && self.photos.is_empty() {
            return None;
        }
        self.id.as_deref().or(self.delivery_id.as_deref())
    }

    pub(crate) fn worker_seed_id(&self) -> Option<&str> {
        if self.streaming || !matches!(self.role.as_str(), "user" | "agent")
            || (self.text.trim().is_empty() && self.photos.is_empty()) {
            return None;
        }
        self.id.as_deref()
    }

    pub(crate) fn matches_reply(&self, id: &str) -> bool {
        self.role == "assistant" && !self.streaming
            && (self.id.as_deref() == Some(id) || self.delivery_id.as_deref() == Some(id))
    }

    pub fn is_handoff(&self) -> bool {
        self.role == "agent" ||
            (self.role == "user" && (self.created_by.as_deref() == Some("agent") ||
                self.sender_thread_id.as_deref().is_some_and(|id| !id.trim().is_empty()) || self.sender_label().is_some() ||
                self.sender_identity.is_some()))
    }

    pub(crate) fn is_own_message(&self) -> bool {
        self.role == "user" && self.scheduled_routine.is_none() && !self.is_handoff()
    }

    fn sender_label(&self) -> Option<&str> {
        self.sender_label.as_deref().map(str::trim).filter(|name| !name.is_empty())
    }

    pub(crate) fn sender_identity(&self) -> Option<&SenderIdentity> {
        self.sender_identity.as_ref().filter(|identity| identity.name().is_some())
    }

    pub(crate) fn legacy_project_sender<'a>(&self, project: &'a Channel) -> Option<&'a str> {
        let id = self.sender_thread_id.as_deref()?.trim();
        (!id.is_empty() && project.thread_id.as_deref() == Some(id) && !project.name.trim().is_empty())
            .then_some(project.name.trim())
    }

    fn attributed_reply(text: &str) -> Option<(&str, &str)> {
        let (id, body) = text.strip_prefix("[[act-as:")?.split_once("]]")?;
        (!id.is_empty() && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
            .then_some((id, body.trim_start()))
    }

    pub fn assistant_sender(&self) -> Option<&str> {
        if self.role != "assistant" { return None; }
        Self::attributed_reply(self.text.trim()).map(|(id, _)| id)
    }

    fn execution_note(text: &str) -> Option<(&str, Value)> {
        let (visible, note) = text.strip_suffix("</tot-act-as>")?.rsplit_once("\n\n<tot-act-as>")?;
        let data = serde_json::from_str::<Value>(note).ok()?;
        (data["invoke"].is_string() || data["available"].is_array() || data["create"] == true)
            .then_some((visible.trim_end(), data))
    }

    fn invoked_id(note: &Value) -> Option<&str> {
        note["invoke"].as_str().filter(|id| !id.is_empty())
    }

    /// Attribution already recorded by the host, with its historical label as fallback.
    pub fn addressed_recipient(&self) -> Option<(String, Option<String>)> {
        if !self.is_own_message() { return None; }
        let (_, note) = Self::execution_note(self.text.trim())?;
        let id = Self::invoked_id(&note)?.to_owned();
        let name = note["name"].as_str().map(str::to_owned);
        Some((id, name))
    }

    pub fn presentation<'a>(
        &'a self,
        catalog: &'a Catalog,
        assistant: &'a str,
        project: Option<&'a Channel>,
    ) -> Option<(&'a str, &'a str)> {
        self.presentation_details(catalog, assistant, project).map(|p| (p.speaker, p.body))
    }

    /// Resolve attribution and the visible text together so the virtual row
    /// pass needn't parse the same message again to group speakers and mentions.
    pub(crate) fn presentation_details<'a>(
        &'a self,
        catalog: &'a Catalog,
        assistant: &'a str,
        project: Option<&'a Channel>,
    ) -> Option<Presentation<'a>> {
        let mut body = self.text.trim();
        let mut sender = None;
        let mut recipient = None;
        let speaker = match self.role.as_str() {
            "assistant" => {
                if let Some((id, rest)) = Self::attributed_reply(body) {
                    sender = Some(id);
                    body = rest;
                    catalog
                        .project_bots
                        .iter()
                        .find(|c| c.id == id)
                        .map(|c| c.name.as_str())
                        .or_else(|| {
                            catalog
                                .personas
                                .iter()
                                .find(|p| p.id == id)
                                .map(|p| p.name.as_str())
                        })
                        .unwrap_or(id)
                } else {
                    assistant
                }
            }
            "agent" | "user" if self.is_handoff() => {
                self.sender_identity.as_ref().and_then(SenderIdentity::name)
                    .or_else(|| project.and_then(|p| self.legacy_project_sender(p)))
                    .or_else(|| self.sender_label())
                    .unwrap_or("Unknown agent")
            }
            "user" if self.scheduled_routine.is_some() => "Scheduled routine",
            "user" => {
                if let Some((visible, note)) = Self::execution_note(body) {
                    recipient = Self::invoked_id(&note).map(str::to_owned);
                    body = visible;
                }
                "You"
            }
            _ => return None,
        };
        // A message of attachments alone still shows, as its files.
        (!body.is_empty() || !self.photos.is_empty()).then_some(Presentation { speaker, body, sender, recipient })
    }
}
