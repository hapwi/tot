use crate::{
    appearance::ThemeColors,
    host::{
        ApprovalChoice, Catalog, Channel, CoordinatorAnswerReceipt, CoordinatorPendingRequest,
        DecisionQuestion, DecisionsSnapshot, Host, PendingInputReceipt, PendingInputRequest,
        QuestionOption, Run,
    },
    icons,
};
use rune::{
    Color, Cursor, El, Latest, ScrollSpec, TextEdit, TextStyle, Waker, auto_grow, col, el, icon,
    row, text, text_input,
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

const MAX_ANSWER_CHARS: usize = 24_000;

const TITLE_LINE: f32 = 19.;
const TITLE: TextStyle = TextStyle::new(14., 600.).lh(TITLE_LINE);
const BODY: TextStyle = TextStyle::new(14., 400.).lh(21.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const SECTION: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);

/// Computes whether a paired or local connection is allowed to submit decisions.
///
/// Mirrors `src/pairing.ts`: `/api/pending-input/answer` and `/api/coordinator/answer`
/// require `approvals:answer` on paired connections; local unauthenticated loopback
/// connections without an explicit scope list retain full host access.
pub fn can_answer_from_scopes(scopes: Option<&[String]>, has_access_token: bool) -> bool {
    match scopes {
        Some(list) => list.iter().any(|scope| scope == "approvals:answer"),
        None => !has_access_token,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DecisionOwner {
    /// Project/worker question from `GET /api/pending-input` -> `POST /api/pending-input/answer`.
    WorkerQuestion,
    WorkerPermission,
    /// Primary agent / coordinator approval or question from
    /// `GET /api/coordinator/status` -> `POST /api/coordinator/answer`.
    Coordinator,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DecisionKind {
    Question,
    Approval,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct DecisionId {
    pub owner: DecisionOwner,
    pub key: String,
}

impl DecisionId {
    pub fn worker(key: impl Into<String>) -> Self {
        Self {
            owner: DecisionOwner::WorkerQuestion,
            key: key.into(),
        }
    }

    pub fn coordinator(key: impl Into<String>) -> Self {
        Self {
            owner: DecisionOwner::Coordinator,
            key: key.into(),
        }
    }

    pub fn stable_key(&self) -> String {
        let prefix = match self.owner {
            DecisionOwner::WorkerQuestion => "worker",
            DecisionOwner::WorkerPermission => "worker-permission",
            DecisionOwner::Coordinator => "coordinator",
        };
        format!("{prefix}:{}", self.key)
    }
}

/// Exact host identity for a decision card.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecisionTarget {
    pub environment_id: Option<String>,
    pub thread_id: Option<String>,
    pub run_id: Option<String>,
    pub request_id: String,
    pub project_id: Option<String>,
    pub project_title: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DecisionAvailability {
    /// Verified live and actionable by this connection right now.
    Actionable,
    /// Verified live on the host, but this client lacks `approvals:answer`.
    MissingScope,
    /// Host is checking or a previous response is unconfirmed (`status == "unverified"`).
    Unverified(String),
    /// A response is already in flight on the host (`status == "responding"`) or locally.
    Responding,
    /// Not live, not resumable, or missing required exact identity/schema.
    NotActionable(String),
    /// Previous local submission failed ambiguously or for an approval; requires explicit
    /// status check before another attempt.
    Uncertain(String),
}

impl DecisionAvailability {
    pub fn is_actionable(&self) -> bool {
        matches!(self, Self::Actionable)
    }

    /// True only when the host has verified this decision as live and pending.
    /// Used to drive urgent attention badges without phantom/stale inflation.
    pub fn is_live_pending(&self) -> bool {
        matches!(self, Self::Actionable | Self::MissingScope)
    }

    /// True when this decision should render as a full interactive card (and appear in the
    /// thread/main drawer): live pending, read-only live, actively sending, or uncertain
    /// after an ambiguous submission. Offline/unverified and non-actionable items are
    /// summarized quietly instead of repeating full cards.
    pub fn is_interactive_card(&self) -> bool {
        matches!(
            self,
            Self::Actionable | Self::MissingScope | Self::Responding | Self::Uncertain(_)
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecisionCard {
    pub id: DecisionId,
    pub kind: DecisionKind,
    pub target: DecisionTarget,
    pub title: String,
    pub summary: Option<String>,
    pub questions: Vec<DecisionQuestion>,
    pub schema_hash: Option<String>,
    pub blocking: bool,
    pub allowed_decisions: Vec<ApprovalChoice>,
    pub host_status: String,
    pub host_error: Option<String>,
    pub availability: DecisionAvailability,
    pub schema_changed: bool,
}

const APPROVAL_CHOICES: [ApprovalChoice; 3] = [
    ApprovalChoice::Cancel,
    ApprovalChoice::Decline,
    ApprovalChoice::AcceptOnce,
];

fn offered_choices(values: &[String]) -> Vec<ApprovalChoice> {
    APPROVAL_CHOICES.into_iter()
        .filter(|choice| values.iter().any(|value| value == choice.wire_value()))
        .collect()
}

impl DecisionCard {
    fn needs_attention(&self) -> bool {
        self.blocking && self.availability.is_live_pending()
    }

    pub fn badge_label(&self) -> &'static str {
        match self.kind {
            DecisionKind::Approval => "Approval needed",
            DecisionKind::Question => "Needs your response",
        }
    }
}

#[derive(Clone, Default)]
pub struct DecisionDraft {
    pub schema_hash: Option<String>,
    pub selected: HashMap<String, Vec<String>>,
    pub custom: HashMap<String, TextEdit>,
    pub schema_changed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubmitError {
    pub message: String,
    pub ambiguous: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    Success,
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecisionNotice {
    pub kind: NoticeKind,
    pub message: String,
}

/// Honest notice when `/api/act-as` reports `attention` for a channel or worker that has
/// no matching live decision in `/api/pending-input` or `/api/coordinator/status`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StaleAttentionNotice {
    pub project_id: String,
    pub project_name: String,
    pub thread_id: Option<String>,
    pub run_id: Option<String>,
    pub worker_title: Option<String>,
    pub reported_kind: String,
    pub reason: String,
}

enum SubmissionResult {
    Worker(Result<PendingInputReceipt, String>),
    Coordinator {
        is_approval: bool,
        result: Result<CoordinatorAnswerReceipt, String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ResolvedAnswer {
    Typed(String),
    SelectedSingle(String),
    SelectedMulti(Vec<String>),
}

/// Scope filter for the pinned inset response drawer in Tot chat, project chat, or worker threads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawerScope {
    /// Primary Tot chat: shows coordinator approvals/questions first, then worker questions.
    MainChat,
    /// Exact worker or bot thread within the current environment.
    Thread { thread_id: String, environment_id: Option<String> },
    /// Project channel: shows questions owned by this project in the current environment.
    Project {
        project_id: String,
        environment_id: Option<String>,
    },
}

/// Self-contained state for live project/worker questions and primary-agent decisions.
pub struct DecisionState {
    host: Host,
    pub can_answer: bool,
    wake: Option<Waker>,
    refresh_job: Latest<(DecisionsSnapshot, Vec<crate::host::PrivateRequest>)>,
    private_requests: Vec<crate::host::PrivateRequest>,
    private_fields: HashMap<String, [TextEdit; 2]>,
    private_job: Latest<(String, bool)>,
    private_error: Option<String>,
    submissions: HashMap<DecisionId, Latest<SubmissionResult>>,
    pub items: Vec<DecisionCard>,
    drafts: HashMap<DecisionId, DecisionDraft>,
    empty_edit: TextEdit,
    pub notices: Vec<DecisionNotice>,
    pub pending_input_error: Option<String>,
    pub coordinator_error: Option<String>,
    pub loaded_pending_inputs: bool,
    pub loaded_coordinator: bool,
    confirmed: HashSet<DecisionId>,
    uncertain: HashMap<DecisionId, String>,
    reconcile_requested: HashSet<DecisionId>,
    submit_errors: HashMap<DecisionId, SubmitError>,
    drawer_collapsed: bool,
    drawer_selected: Option<DecisionId>,
}

impl DecisionState {
    pub fn new(host: Host, can_answer: bool) -> Self {
        Self {
            host,
            can_answer,
            wake: None,
            refresh_job: Latest::default(),
            private_requests: Vec::new(),
            private_fields: HashMap::new(),
            private_job: Latest::default(),
            private_error: None,
            submissions: HashMap::new(),
            items: Vec::new(),
            drafts: HashMap::new(),
            empty_edit: TextEdit::new(""),
            notices: Vec::new(),
            pending_input_error: None,
            coordinator_error: None,
            loaded_pending_inputs: false,
            loaded_coordinator: false,
            confirmed: HashSet::new(),
            uncertain: HashMap::new(),
            reconcile_requested: HashSet::new(),
            submit_errors: HashMap::new(),
            drawer_collapsed: false,
            drawer_selected: None,
        }
    }

    pub fn set_waker(&mut self, wake: Waker) {
        self.refresh_job.set_waker(wake.clone());
        self.private_job.set_waker(wake.clone());
        for job in self.submissions.values() {
            job.set_waker(wake.clone());
        }
        self.wake = Some(wake);
    }

    pub fn is_refreshing(&self) -> bool {
        self.refresh_job.is_pending()
    }

    pub fn refresh(&self) {
        let host = self.host.clone();
        self.refresh_job
            .request((), move |_| host.decisions_snapshot());
    }

    pub fn refresh_if_idle(&self) {
        if !self.refresh_job.is_pending() {
            self.refresh();
        }
    }

    /// Polls background decision refreshes and in-flight submissions.
    /// Returns `true` when UI state changed.
    pub fn poll(&mut self, catalog: &Catalog) -> bool {
        let mut changed = false;
        if let Some((snapshot, private)) = self.refresh_job.take() {
            self.private_fields.retain(|id, _| private.iter().any(|r| &r.id == id));
            for request in &private {
                self.private_fields.entry(request.id.clone()).or_insert_with(private_fields);
            }
            self.private_requests = private;
            self.apply_snapshot(snapshot, catalog);
            changed = true;
        }
        if let Some((id, ok)) = self.private_job.take() {
            if ok {
                self.private_requests.retain(|r| r.id != id);
                self.private_fields.remove(&id);
            } else {
                self.private_error = Some(id);
            }
            self.refresh();
            changed = true;
        }
        let finished: Vec<_> = self
            .submissions
            .iter()
            .filter_map(|(id, job)| job.take().map(|res| (id.clone(), res)))
            .collect();
        for (id, outcome) in finished {
            self.submissions.remove(&id);
            self.finish_submission(id, outcome);
            changed = true;
        }
        changed
    }

    /// Deterministic snapshot ingestion; reconciles exact IDs, schema changes,
    /// confirmed/uncertain attempts, deduplication, and availability.
    pub fn apply_snapshot(&mut self, snapshot: DecisionsSnapshot, catalog: &Catalog) {
        let mut next_items: Vec<DecisionCard> = Vec::new();
        let mut seen_ids = HashSet::new();

        match snapshot.pending_inputs {
            Ok(requests) => {
                self.loaded_pending_inputs = true;
                self.pending_input_error = None;
                for req in requests {
                    let id = DecisionId::worker(req.key.clone());
                    if !seen_ids.insert(id.clone()) {
                        continue;
                    }
                    if self.confirmed.contains(&id) {
                        continue;
                    }
                    let card = self.build_worker_card(req, catalog);
                    push_deduped_card(&mut next_items, card);
                }
            }
            Err(error) => {
                self.pending_input_error = Some(error);
                for existing in &self.items {
                    if existing.id.owner == DecisionOwner::WorkerQuestion
                        && !self.confirmed.contains(&existing.id)
                        && !matches!(existing.availability, DecisionAvailability::NotActionable(_))
                        && seen_ids.insert(existing.id.clone())
                    {
                        let mut kept = existing.clone();
                        kept.availability = if self.submissions.contains_key(&existing.id) {
                            DecisionAvailability::Responding
                        } else if let Some(msg) = self.uncertain.get(&existing.id) {
                            DecisionAvailability::Uncertain(msg.clone())
                        } else {
                            DecisionAvailability::Unverified(
                                "Could not refresh worker questions. Check status before answering."
                                    .into(),
                            )
                        };
                        push_deduped_card(&mut next_items, kept);
                    }
                }
            }
        }

        match snapshot.coordinator {
            Ok(status) => {
                self.loaded_coordinator = true;
                self.coordinator_error = None;
                for req in status.worker_permissions {
                    let id = DecisionId { owner: DecisionOwner::WorkerPermission, key: req.key.clone() };
                    if seen_ids.insert(id.clone()) && !self.confirmed.contains(&id)
                        && let Some(card) = self.worker_permission_card(id, req)
                    {
                        next_items.push(card);
                    }
                }
                let session = status.session.as_ref();
                for req in status.pending {
                    let id = DecisionId::coordinator(req.key.clone());
                    if !seen_ids.insert(id.clone()) {
                        continue;
                    }
                    if self.confirmed.contains(&id) {
                        continue;
                    }
                    let card = self.build_coordinator_card(req, session, catalog);
                    push_deduped_card(&mut next_items, card);
                }
            }
            Err(error) => {
                self.coordinator_error = Some(error);
                for existing in &self.items {
                    if existing.id.owner != DecisionOwner::WorkerQuestion
                        && !self.confirmed.contains(&existing.id)
                        && !matches!(existing.availability, DecisionAvailability::NotActionable(_))
                        && seen_ids.insert(existing.id.clone())
                    {
                        let mut kept = existing.clone();
                        kept.availability = if self.submissions.contains_key(&existing.id) {
                            DecisionAvailability::Responding
                        } else if let Some(msg) = self.uncertain.get(&existing.id) {
                            DecisionAvailability::Uncertain(msg.clone())
                        } else {
                            DecisionAvailability::Unverified(
                                "Could not refresh coordinator decisions. Check status before answering."
                                    .into(),
                            )
                        };
                        push_deduped_card(&mut next_items, kept);
                    }
                }
            }
        }

        // Drop local tracking for requests that the host no longer reports as open.
        self.confirmed.retain(|id| seen_ids.contains(id));
        self.uncertain.retain(|id, _| seen_ids.contains(id));
        self.submit_errors.retain(|id, _| seen_ids.contains(id));
        self.reconcile_requested.retain(|id| seen_ids.contains(id));
        self.drafts.retain(|id, _| seen_ids.contains(id));

        self.items = next_items;
    }

    fn build_worker_card(&mut self, req: PendingInputRequest, catalog: &Catalog) -> DecisionCard {
        let id = DecisionId::worker(req.key.clone());
        let matched = find_thread_context(catalog, &req.thread_id);
        let request_id = non_empty(req.request_id.as_deref()).unwrap_or_default();
        let env_id = non_empty(Some(req.environment_id.as_str()));
        let thread_id = non_empty(Some(req.thread_id.as_str()));
        let schema_hash = non_empty(req.schema_hash.as_deref());

        let schema_changed =
            self.sync_draft(&id, schema_hash.as_deref(), &req.questions);

        // Explicit user "Check status" clears local uncertainty only if host verifies pending.
        if self.reconcile_requested.remove(&id) && req.status == "pending" {
            self.uncertain.remove(&id);
            self.submit_errors.remove(&id);
        }

        let availability = if req.responding || self.submissions.contains_key(&id) {
            DecisionAvailability::Responding
        } else if let Some(msg) = self.uncertain.get(&id) {
            DecisionAvailability::Uncertain(msg.clone())
        } else if req.status == "unverified" {
            DecisionAvailability::Unverified(
                req.error
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Checking whether this question is still open…".into()),
            )
        } else if req.status != "pending" {
            DecisionAvailability::NotActionable(format!(
                "This question is {} and cannot be answered here.",
                if req.status.is_empty() {
                    "not pending"
                } else {
                    &req.status
                }
            ))
        } else if request_id.is_empty() {
            DecisionAvailability::NotActionable(
                "Missing exact request ID for this worker question.".into(),
            )
        } else if env_id.is_none() || thread_id.is_none() {
            DecisionAvailability::NotActionable(
                "Missing exact environment or thread identity for this worker question.".into(),
            )
        } else if schema_hash.is_none() {
            DecisionAvailability::NotActionable(
                "Waiting for a verified question schema before answering.".into(),
            )
        } else if req.questions.is_empty() {
            DecisionAvailability::NotActionable(
                "No answerable questions were returned for this request.".into(),
            )
        } else if !self.can_answer {
            DecisionAvailability::MissingScope
        } else {
            DecisionAvailability::Actionable
        };

        let title = if !req.title.trim().is_empty() {
            req.title.trim().to_owned()
        } else {
            req.questions
                .first()
                .and_then(|q| q.header.as_deref())
                .filter(|h| !h.trim().is_empty())
                .unwrap_or("Worker question")
                .to_owned()
        };

        DecisionCard {
            id,
            kind: DecisionKind::Question,
            target: DecisionTarget {
                environment_id: env_id,
                thread_id,
                run_id: matched.as_ref().and_then(|m| m.run_id.clone()),
                request_id,
                project_id: req
                    .project_id
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| matched.as_ref().map(|m| m.project_id.clone())),
                project_title: req
                    .project_title
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| matched.as_ref().map(|m| m.project_name.clone())),
            },
            title,
            summary: None,
            questions: req.questions,
            schema_hash,
            allowed_decisions: vec![],
            blocking: req.blocking.unwrap_or(true),
            host_status: req.status,
            host_error: req.error.filter(|s| !s.trim().is_empty()),
            availability,
            schema_changed,
        }
    }

    // Worker permission targets come only from the request. The current chat
    // session and catalog can refer to a different run of the same thread.
    fn worker_permission_card(
        &mut self,
        id: DecisionId,
        req: crate::host::WorkerPermission,
    ) -> Option<DecisionCard> {
        let allowed_decisions = offered_choices(&req.allowed_decisions);
        if allowed_decisions.is_empty() || req.kind != "permission" || !req.live || !req.blocking
            || !matches!(req.status.as_str(), "pending" | "responding")
            || [&req.key, &req.environment_id, &req.project_id, &req.thread_id, &req.run_id, &req.summary]
                .iter().any(|part| part.trim().is_empty())
        {
            return None;
        }
        if self.reconcile_requested.remove(&id) && req.status == "pending" {
            self.uncertain.remove(&id);
            self.submit_errors.remove(&id);
        }
        let availability = if req.status == "responding" || self.submissions.contains_key(&id) {
            DecisionAvailability::Responding
        } else if let Some(error) = self.uncertain.get(&id) {
            DecisionAvailability::Uncertain(error.clone())
        } else if self.can_answer {
            DecisionAvailability::Actionable
        } else {
            DecisionAvailability::MissingScope
        };
        let project = non_empty(Some(&req.project_title)).unwrap_or_else(|| req.project_id.clone());
        let worker = non_empty(Some(&req.title)).unwrap_or_else(|| req.thread_id.clone());
        Some(DecisionCard {
            id,
            kind: DecisionKind::Approval,
            target: DecisionTarget {
                environment_id: Some(req.environment_id),
                project_id: Some(req.project_id),
                project_title: Some(project),
                thread_id: Some(req.thread_id),
                run_id: Some(req.run_id),
                request_id: req.key,
            },
            title: worker,
            summary: Some(req.summary),
            questions: vec![],
            schema_hash: None,
            allowed_decisions,
            blocking: true,
            host_status: req.status,
            host_error: None,
            availability,
            schema_changed: false,
        })
    }

    fn build_coordinator_card(
        &mut self,
        req: CoordinatorPendingRequest,
        session: Option<&crate::host::CoordinatorSession>,
        catalog: &Catalog,
    ) -> DecisionCard {
        let id = DecisionId::coordinator(req.key.clone());
        let kind = if req.kind == "permission" {
            DecisionKind::Approval
        } else {
            DecisionKind::Question
        };
        let schema_hash = non_empty(req.schema_hash.as_deref());
        let allowed_decisions = match (kind, req.allowed_decisions.as_deref()) {
            (DecisionKind::Approval, None) => APPROVAL_CHOICES.to_vec(),
            (DecisionKind::Approval, Some(values)) => offered_choices(values),
            (DecisionKind::Question, _) => vec![],
        };
        let schema_changed = if kind == DecisionKind::Question {
            self.sync_draft(&id, schema_hash.as_deref(), &req.questions)
        } else {
            false
        };

        if self.reconcile_requested.remove(&id) && req.status == "pending" && req.live {
            self.uncertain.remove(&id);
            self.submit_errors.remove(&id);
        }

        let thread_id = session.and_then(|s| non_empty(s.thread_id.as_deref()));
        let env_id = session.and_then(|s| non_empty(s.environment_id.as_deref()));
        let run_id = session.and_then(|s| non_empty(s.active_run_id.as_deref()));
        let matched = thread_id
            .as_deref()
            .and_then(|tid| find_thread_context(catalog, tid));

        // Only locally initiated submissions show "Response pending" (`Responding`).
        // Host-reported `responding`, `rejected`, `unknown`, or historic zero-question
        // `uncertain` entries must never render as currently sending or inflate urgent counts.
        let availability = if self.submissions.contains_key(&id) {
            DecisionAvailability::Responding
        } else if let Some(msg) = self.uncertain.get(&id) {
            DecisionAvailability::Uncertain(msg.clone())
        } else if req.status == "responding" {
            DecisionAvailability::NotActionable(
                "Response already submitted on the host.".into(),
            )
        } else if req.status == "rejected" {
            DecisionAvailability::NotActionable(
                "Previous response was rejected on the host.".into(),
            )
        } else if matches!(req.status.as_str(), "uncertain" | "unknown") {
            let has_prompt = kind == DecisionKind::Approval || !req.questions.is_empty();
            if has_prompt && req.live && req.blocking.unwrap_or(true) {
                DecisionAvailability::Uncertain(
                    "Status could not be confirmed on the host. Check status before retrying."
                        .into(),
                )
            } else {
                DecisionAvailability::NotActionable(
                    "Historic decision status is uncertain on the host.".into(),
                )
            }
        } else if req.status != "pending" {
            DecisionAvailability::NotActionable(format!(
                "This decision is {} on the host.",
                if req.status.is_empty() {
                    "not pending"
                } else {
                    &req.status
                }
            ))
        } else if !req.live {
            DecisionAvailability::NotActionable(
                "This decision no longer has a live response channel on the host.".into(),
            )
        } else if req.key.trim().is_empty() {
            DecisionAvailability::NotActionable("Missing exact request ID.".into())
        } else if thread_id.is_none() {
            DecisionAvailability::NotActionable(
                "Primary agent thread identity is unavailable.".into(),
            )
        } else if kind == DecisionKind::Approval && allowed_decisions.is_empty() {
            DecisionAvailability::NotActionable("No supported decisions were offered.".into())
        } else if kind == DecisionKind::Question && req.questions.is_empty() {
            DecisionAvailability::NotActionable(
                "No answerable questions were returned for this decision.".into(),
            )
        } else if !self.can_answer {
            DecisionAvailability::MissingScope
        } else {
            DecisionAvailability::Actionable
        };

        let summary = non_empty(req.summary.as_deref());
        let title = match kind {
            DecisionKind::Approval => "Approval requested".to_owned(),
            DecisionKind::Question => req
                .questions
                .first()
                .and_then(|q| q.header.as_deref())
                .filter(|h| !h.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| "Question from Tot".to_owned()),
        };

        DecisionCard {
            id,
            kind,
            target: DecisionTarget {
                environment_id: env_id,
                thread_id,
                run_id,
                request_id: req.key,
                project_id: matched.as_ref().map(|m| m.project_id.clone()),
                project_title: matched
                    .as_ref()
                    .map(|m| m.project_name.clone())
                    .or_else(|| Some("Tot".into())),
            },
            title,
            summary,
            questions: req.questions,
            schema_hash,
            allowed_decisions,
            blocking: req.blocking.unwrap_or(true),
            host_status: req.status,
            host_error: None,
            availability,
            schema_changed,
        }
    }

    fn sync_draft(
        &mut self,
        id: &DecisionId,
        schema_hash: Option<&str>,
        questions: &[DecisionQuestion],
    ) -> bool {
        let draft = self.drafts.entry(id.clone()).or_insert_with(|| {
            let mut d = DecisionDraft {
                schema_hash: schema_hash.map(str::to_owned),
                selected: HashMap::new(),
                custom: HashMap::new(),
                schema_changed: false,
            };
            for q in questions {
                if let Some(initial) = &q.initial_answer {
                    d.custom.insert(q.id.clone(), TextEdit::new(initial));
                }
            }
            d
        });

        let hash_changed = matches!((&draft.schema_hash, schema_hash), (Some(old), Some(new)) if old != new);
        if hash_changed {
            let valid_ids: HashSet<&str> = questions.iter().map(|q| q.id.as_str()).collect();
            draft.selected.retain(|qid, _| valid_ids.contains(qid.as_str()));
            draft.custom.retain(|qid, _| valid_ids.contains(qid.as_str()));
            draft.schema_hash = schema_hash.map(str::to_owned);
            draft.schema_changed = true;
        } else if draft.schema_hash.is_none() && schema_hash.is_some() {
            draft.schema_hash = schema_hash.map(str::to_owned);
        }

        // Ensure every question with an initial_answer has an initialized TextEdit.
        for q in questions {
            if let Some(initial) = &q.initial_answer {
                draft
                    .custom
                    .entry(q.id.clone())
                    .or_insert_with(|| TextEdit::new(initial));
            }
        }
        draft.schema_changed
    }

    /// Count of verified blocking decisions (for urgent In flight badges).
    pub fn live_decision_count(&self) -> usize {
        self.items
            .iter()
            .filter(|item| {
                !self.confirmed.contains(&item.id) && item.needs_attention()
            })
            .count()
    }

    /// Count of decisions this client can actively answer right now.
    #[cfg(test)]
    pub fn actionable_count(&self) -> usize {
        self.items
            .iter()
            .filter(|item| {
                !self.confirmed.contains(&item.id) && item.availability.is_actionable()
            })
            .count()
    }

    /// Verified live attention label for an exact thread ID.
    /// Never trusts stale `/api/act-as` attention flags.
    pub fn live_attention_for_thread(&self, thread_id: &str) -> Option<&'static str> {
        self.pending_for_thread(thread_id).map(DecisionCard::badge_label)
    }

    pub(crate) fn pending_for_thread(&self, thread_id: &str) -> Option<&DecisionCard> {
        self.items.iter().filter(|item| {
            item.target.thread_id.as_deref() == Some(thread_id)
                && !self.confirmed.contains(&item.id) && item.needs_attention()
        }).min_by_key(|item| item.kind != DecisionKind::Approval)
    }

    /// Verified live attention label for a project channel (its bot thread or any worker thread).
    pub fn live_attention_for_channel(&self, channel: &Channel) -> Option<&'static str> {
        let mut has_question = false;
        if let Some(tid) = channel.thread_id.as_deref() {
            match self.live_attention_for_thread(tid) {
                Some("Approval needed") => return Some("Approval needed"),
                Some(_) => has_question = true,
                None => {}
            }
        }
        for worker in &channel.workers {
            match self.live_attention_for_thread(&worker.thread_id) {
                Some("Approval needed") => return Some("Approval needed"),
                Some(_) => has_question = true,
                None => {}
            }
        }
        has_question.then_some("Needs your response")
    }

    /// Reconciles a worker run's displayed activity using verified live decisions instead of
    /// trusting potentially stale `run.attention`.
    pub fn reconcile_run_activity(&self, thread_id: &str, run: &Run) -> Option<&'static str> {
        self.live_attention_for_thread(thread_id)
            .or_else(|| run.non_attention_activity())
    }

    /// Reconciles a project channel's displayed activity using verified live decisions instead
    /// of trusting potentially stale `channel.attention`.
    pub fn reconcile_channel_activity(&self, channel: &Channel) -> Option<&'static str> {
        self.live_attention_for_channel(channel)
            .or_else(|| channel.non_attention_activity())
    }

    /// Detects channels or workers where `/api/act-as` reports `attention` without any
    /// corresponding live/unverified/responding decision card from `/api/pending-input` or
    /// `/api/coordinator/status`.
    pub fn stale_attention_notices(&self, catalog: &Catalog) -> Vec<StaleAttentionNotice> {
        if !self.loaded_pending_inputs && !self.loaded_coordinator {
            return Vec::new();
        }
        let known_threads: HashSet<&str> = self
            .items
            .iter()
            .filter_map(|item| item.target.thread_id.as_deref())
            .collect();

        let mut notices = Vec::new();
        for channel in &catalog.project_bots {
            if let Some(kind) = channel.attention.as_deref()
                && matches!(kind, "approval" | "question")
            {
                let covered = channel
                    .thread_id
                    .as_deref()
                    .is_some_and(|tid| known_threads.contains(tid));
                if !covered {
                    notices.push(StaleAttentionNotice {
                        project_id: channel.id.clone(),
                        project_name: channel.name.clone(),
                        thread_id: channel.thread_id.clone(),
                        run_id: None,
                        worker_title: None,
                        reported_kind: kind.to_owned(),
                        reason: stale_attention_reason(kind, false),
                    });
                }
            }
            for worker in &channel.workers {
                if let Some(kind) = worker.run.attention.as_deref()
                    && matches!(kind, "approval" | "question")
                    && !known_threads.contains(worker.thread_id.as_str())
                {
                    notices.push(StaleAttentionNotice {
                        project_id: channel.id.clone(),
                        project_name: channel.name.clone(),
                        thread_id: Some(worker.thread_id.clone()),
                        run_id: worker.run.exact_run_id().map(str::to_owned),
                        worker_title: Some(worker.task_title()),
                        reported_kind: kind.to_owned(),
                        reason: stale_attention_reason(kind, true),
                    });
                }
            }
        }
        notices
    }

    pub fn is_option_selected(&self, id: &DecisionId, question_id: &str, value: &str) -> bool {
        self.drafts
            .get(id)
            .and_then(|d| d.selected.get(question_id))
            .is_some_and(|values| values.iter().any(|v| v == value))
    }

    pub fn toggle_option(
        &mut self,
        id: &DecisionId,
        question_id: &str,
        value: &str,
        multi_select: bool,
    ) {
        let draft = self.drafts.entry(id.clone()).or_default();
        draft.schema_changed = false;
        let entry = draft.selected.entry(question_id.to_owned()).or_default();
        if multi_select {
            if let Some(pos) = entry.iter().position(|v| v == value) {
                entry.remove(pos);
            } else {
                entry.push(value.to_owned());
            }
        } else {
            entry.clear();
            entry.push(value.to_owned());
        }
        // Selecting an option replaces any typed custom text for this question.
        draft
            .custom
            .insert(question_id.to_owned(), TextEdit::new(""));
        if let Some(card) = self.items.iter_mut().find(|c| &c.id == id) {
            card.schema_changed = false;
        }
        if self.submit_errors.get(id).is_some_and(|e| !e.ambiguous) {
            self.submit_errors.remove(id);
        }
    }

    pub fn custom_input(&self, id: &DecisionId, question_id: &str) -> &TextEdit {
        self.drafts
            .get(id)
            .and_then(|d| d.custom.get(question_id))
            .unwrap_or(&self.empty_edit)
    }

    pub fn custom_input_mut(&mut self, id: &DecisionId, question_id: &str) -> &mut TextEdit {
        let draft = self.drafts.entry(id.clone()).or_default();
        draft.schema_changed = false;
        if let Some(card) = self.items.iter_mut().find(|c| &c.id == id) {
            card.schema_changed = false;
        }
        if self.submit_errors.get(id).is_some_and(|e| !e.ambiguous) {
            self.submit_errors.remove(id);
        }
        draft
            .custom
            .entry(question_id.to_owned())
            .or_insert_with(|| TextEdit::new(""))
    }

    pub fn error_for(&self, id: &DecisionId) -> Option<&SubmitError> {
        self.submit_errors.get(id)
    }

    #[cfg(test)]
    pub fn is_submitting(&self, id: &DecisionId) -> bool {
        self.submissions.contains_key(id)
    }

    pub fn dismiss_notice(&mut self, index: usize) {
        if index < self.notices.len() {
            self.notices.remove(index);
        }
    }

    #[cfg(test)]
    pub fn is_drawer_collapsed(&self) -> bool {
        self.drawer_collapsed
    }

    pub fn set_drawer_collapsed(&mut self, collapsed: bool) {
        self.drawer_collapsed = collapsed;
    }

    /// Focuses and expands a specific decision in the pinned response drawer.
    pub fn focus_decision(&mut self, id: &DecisionId) {
        self.drawer_selected = Some(id.clone());
        self.drawer_collapsed = false;
    }

    /// Returns interactive open decisions matching a drawer scope, ordered with coordinator
    /// decisions first in `MainChat`. Offline/unverified and non-actionable items are excluded
    /// so the thread drawer stays focused on actual actionable or in-flight decisions.
    pub fn items_for_scope(&self, scope: &DrawerScope) -> Vec<&DecisionCard> {
        let mut matched: Vec<&DecisionCard> = self
            .items
            .iter()
            .filter(|card| {
                !self.confirmed.contains(&card.id)
                    && card.availability.is_interactive_card()
                    && matches_scope(card, scope)
            })
            .collect();
        if matches!(scope, DrawerScope::MainChat) {
            matched.sort_by_key(|card| match card.id.owner {
                DecisionOwner::Coordinator => 0u8,
                DecisionOwner::WorkerPermission => 1u8,
                DecisionOwner::WorkerQuestion => 2u8,
            });
        }
        matched
    }

    /// Pages to the previous (`-1`) or next (`+1`) decision inside a drawer scope.
    pub fn select_drawer_relative(&mut self, scope: &DrawerScope, step: isize) {
        let ids: Vec<DecisionId> = self
            .items_for_scope(scope)
            .into_iter()
            .map(|c| c.id.clone())
            .collect();
        if ids.len() <= 1 {
            return;
        }
        let current = self
            .drawer_selected
            .as_ref()
            .and_then(|sel| ids.iter().position(|id| id == sel))
            .unwrap_or(0);
        let len = ids.len() as isize;
        let next = ((current as isize + step).rem_euclid(len)) as usize;
        self.drawer_selected = Some(ids[next].clone());
        self.drawer_collapsed = false;
    }

    pub fn can_submit_question(&self, id: &DecisionId) -> bool {
        let Some(card) = self.items.iter().find(|c| &c.id == id) else {
            return false;
        };
        if card.kind != DecisionKind::Question
            || !card.availability.is_actionable()
            || self.submissions.contains_key(id)
        {
            return false;
        }
        self.build_answers_payload(card).is_some()
    }

    pub fn submit_question(&mut self, id: &DecisionId) {
        let Some(card) = self.items.iter().find(|c| &c.id == id).cloned() else {
            return;
        };
        if card.kind != DecisionKind::Question
            || !card.availability.is_actionable()
            || self.submissions.contains_key(id)
        {
            return;
        }
        let Some(answers) = self.build_answers_payload(&card) else {
            self.submit_errors.insert(
                id.clone(),
                SubmitError {
                    message: "Answer all required questions before sending.".into(),
                    ambiguous: false,
                },
            );
            return;
        };

        self.submit_errors.remove(id);
        if let Some(item) = self.items.iter_mut().find(|c| &c.id == id) {
            item.availability = DecisionAvailability::Responding;
        }

        let job = Latest::default();
        if let Some(wake) = &self.wake {
            job.set_waker(wake.clone());
        }
        let host = self.host.clone();
        let key = card.id.key.clone();
        let schema_hash = card.schema_hash.clone();
        match card.id.owner {
            DecisionOwner::WorkerPermission => return,
            DecisionOwner::WorkerQuestion => {
                let Some(hash) = schema_hash.filter(|h| !h.trim().is_empty()) else {
                    self.submit_errors.insert(
                        id.clone(),
                        SubmitError {
                            message: "Missing verified question schema. Check status before retrying.".into(),
                            ambiguous: true,
                        },
                    );
                    return;
                };
                job.request((), move |_| {
                    SubmissionResult::Worker(host.answer_pending_input(&key, &hash, &answers))
                });
            }
            DecisionOwner::Coordinator => {
                job.request((), move |_| SubmissionResult::Coordinator {
                    is_approval: false,
                    result: host.answer_coordinator_question(&key, schema_hash.as_deref(), &answers),
                });
            }
        }
        self.submissions.insert(id.clone(), job);
    }

    /// Explicitly dispatches a user-chosen one-time approval decision (`Approve once`,
    /// `Decline`, or `Cancel`). Never inferred or auto-replayed.
    pub fn submit_approval(&mut self, id: &DecisionId, choice: ApprovalChoice) {
        let Some(card) = self.items.iter().find(|c| &c.id == id).cloned() else {
            return;
        };
        if card.kind != DecisionKind::Approval
            || !card.allowed_decisions.contains(&choice)
            || !card.availability.is_actionable()
            || self.submissions.contains_key(id)
            || self.uncertain.contains_key(id)
        {
            return;
        }

        self.submit_errors.remove(id);
        if let Some(item) = self.items.iter_mut().find(|c| &c.id == id) {
            item.availability = DecisionAvailability::Responding;
        }

        let job = Latest::default();
        if let Some(wake) = &self.wake {
            job.set_waker(wake.clone());
        }
        let host = self.host.clone();
        let key = card.id.key.clone();
        job.request((), move |_| SubmissionResult::Coordinator {
            is_approval: true,
            result: if card.id.owner == DecisionOwner::WorkerPermission {
                let target = &card.target;
                host.answer_worker_permission(
                    &key, choice,
                    target.environment_id.as_deref().unwrap_or_default(),
                    target.project_id.as_deref().unwrap_or_default(),
                    target.thread_id.as_deref().unwrap_or_default(),
                    target.run_id.as_deref().unwrap_or_default(),
                )
            } else {
                host.answer_coordinator_approval(&key, choice)
            },
        });
        self.submissions.insert(id.clone(), job);
    }

    pub fn check_status(&mut self, id: &DecisionId) {
        self.reconcile_requested.insert(id.clone());
        self.refresh();
    }

    fn finish_submission(&mut self, id: DecisionId, outcome: SubmissionResult) {
        match outcome {
            SubmissionResult::Worker(Ok(PendingInputReceipt::Answered { .. })) => {
                self.confirmed.insert(id.clone());
                self.uncertain.remove(&id);
                self.submit_errors.remove(&id);
                self.drafts.remove(&id);
                self.items.retain(|c| c.id != id);
                self.push_notice(NoticeKind::Success, "Answer recorded.");
                self.refresh();
            }
            SubmissionResult::Worker(Ok(PendingInputReceipt::Resolved)) => {
                self.confirmed.insert(id.clone());
                self.uncertain.remove(&id);
                self.submit_errors.remove(&id);
                self.items.retain(|c| c.id != id);
                self.push_notice(
                    NoticeKind::Warning,
                    "This question was already resolved on the host.",
                );
                self.refresh();
            }
            SubmissionResult::Worker(Err(error)) => {
                let ambiguous = is_ambiguous_error(&error);
                if ambiguous {
                    self.uncertain.insert(id.clone(), error.clone());
                    if let Some(card) = self.items.iter_mut().find(|c| c.id == id) {
                        card.availability = DecisionAvailability::Uncertain(error.clone());
                    }
                } else if let Some(card) = self.items.iter_mut().find(|c| c.id == id) {
                    card.availability = if self.can_answer {
                        DecisionAvailability::Actionable
                    } else {
                        DecisionAvailability::MissingScope
                    };
                }
                self.submit_errors.insert(
                    id,
                    SubmitError {
                        message: error,
                        ambiguous,
                    },
                );
            }
            SubmissionResult::Coordinator {
                is_approval,
                result:
                    Ok(
                        CoordinatorAnswerReceipt::AwaitingProviderAck
                        | CoordinatorAnswerReceipt::Accepted,
                    ),
            } => {
                self.confirmed.insert(id.clone());
                self.uncertain.remove(&id);
                self.submit_errors.remove(&id);
                self.drafts.remove(&id);
                self.items.retain(|c| c.id != id);
                self.push_notice(
                    NoticeKind::Success,
                    if is_approval {
                        "Decision recorded."
                    } else {
                        "Answer recorded."
                    },
                );
                self.refresh();
            }
            SubmissionResult::Coordinator {
                is_approval,
                result: Err(error),
            } => {
                // Approvals are never blindly replayed after any failed attempt.
                let ambiguous = is_approval || is_ambiguous_error(&error);
                if ambiguous {
                    self.uncertain.insert(id.clone(), error.clone());
                    if let Some(card) = self.items.iter_mut().find(|c| c.id == id) {
                        card.availability = DecisionAvailability::Uncertain(error.clone());
                    }
                } else if let Some(card) = self.items.iter_mut().find(|c| c.id == id) {
                    card.availability = if self.can_answer {
                        DecisionAvailability::Actionable
                    } else {
                        DecisionAvailability::MissingScope
                    };
                }
                self.submit_errors.insert(
                    id,
                    SubmitError {
                        message: error,
                        ambiguous,
                    },
                );
            }
        }
    }

    fn push_notice(&mut self, kind: NoticeKind, message: impl Into<String>) {
        self.notices.push(DecisionNotice {
            kind,
            message: message.into(),
        });
        if self.notices.len() > 3 {
            self.notices.remove(0);
        }
    }

    fn build_answers_payload(&self, card: &DecisionCard) -> Option<Value> {
        let draft = self.drafts.get(&card.id);
        let mut map = Map::new();
        for question in &card.questions {
            let resolved = resolve_question_answer(question, draft);
            if resolved.is_none() && question.is_required() {
                return None;
            }
            match card.id.owner {
                DecisionOwner::WorkerPermission => return None,
                DecisionOwner::WorkerQuestion => {
                    if let Some(ans) = resolved {
                        let value = match ans {
                            ResolvedAnswer::Typed(s) | ResolvedAnswer::SelectedSingle(s) => {
                                Value::String(s)
                            }
                            ResolvedAnswer::SelectedMulti(list) => {
                                Value::Array(list.into_iter().map(Value::String).collect())
                            }
                        };
                        map.insert(question.id.clone(), value);
                    }
                }
                DecisionOwner::Coordinator => {
                    let values: Vec<Value> = match resolved {
                        Some(ResolvedAnswer::Typed(s) | ResolvedAnswer::SelectedSingle(s)) => {
                            vec![Value::String(s)]
                        }
                        Some(ResolvedAnswer::SelectedMulti(list)) => {
                            list.into_iter().map(Value::String).collect()
                        }
                        None => Vec::new(),
                    };
                    map.insert(question.id.clone(), json!({ "answers": values }));
                }
            }
        }
        Some(Value::Object(map))
    }
}

fn resolve_question_answer(
    question: &DecisionQuestion,
    draft: Option<&DecisionDraft>,
) -> Option<ResolvedAnswer> {
    if question.allows_custom() {
        let raw = draft
            .and_then(|d| d.custom.get(&question.id))
            .map(|e| e.text.as_str())
            .or(question.initial_answer.as_deref())
            .unwrap_or("");
        let candidate = if question.initial_answer.is_some() {
            raw
        } else {
            raw.trim()
        };
        if !candidate.is_empty() {
            return (candidate.chars().count() <= MAX_ANSWER_CHARS)
                .then(|| ResolvedAnswer::Typed(candidate.to_owned()));
        }
    }

    let valid: HashSet<&str> = question.options.iter().map(QuestionOption::answer_value).collect();
    let mut chosen = Vec::new();
    if let Some(selected) = draft.and_then(|d| d.selected.get(&question.id)) {
        for value in selected {
            if valid.contains(value.as_str()) && !chosen.iter().any(|existing| existing == value) {
                chosen.push(value.clone());
            }
        }
    }
    if chosen.is_empty() {
        return None;
    }
    if question.is_multi_select() {
        Some(ResolvedAnswer::SelectedMulti(chosen))
    } else {
        Some(ResolvedAnswer::SelectedSingle(chosen.remove(0)))
    }
}

struct ThreadMatch {
    project_id: String,
    project_name: String,
    run_id: Option<String>,
}

fn find_thread_context(catalog: &Catalog, thread_id: &str) -> Option<ThreadMatch> {
    if thread_id.trim().is_empty() {
        return None;
    }
    for channel in &catalog.project_bots {
        if channel.thread_id.as_deref() == Some(thread_id) {
            return Some(ThreadMatch {
                project_id: channel.id.clone(),
                project_name: channel.name.clone(),
                run_id: None,
            });
        }
        if let Some(worker) = channel.workers.iter().find(|w| w.thread_id == thread_id) {
            return Some(ThreadMatch {
                project_id: channel.id.clone(),
                project_name: channel.name.clone(),
                run_id: worker.run.exact_run_id().map(str::to_owned),
            });
        }
    }
    None
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn matches_scope(card: &DecisionCard, scope: &DrawerScope) -> bool {
    match scope {
        DrawerScope::MainChat => true,
        DrawerScope::Thread { thread_id, environment_id } => {
            !thread_id.trim().is_empty()
                && environment_id.is_some()
                && card.target.environment_id == *environment_id
                && card.target.thread_id.as_deref() == Some(thread_id.as_str())
        }
        DrawerScope::Project { project_id, environment_id } => {
            environment_id.is_some()
                && card.target.environment_id == *environment_id
                && card.target.project_id.as_deref() == Some(project_id.as_str())
        }
    }
}

fn is_ambiguous_error(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("ambiguous")
        || lower.contains("unconfirmed")
        || lower.contains("not confirm")
        || lower.contains("did not confirm")
        || lower.contains("could not reach")
        || lower.contains("reconcil")
        || lower.contains("still being confirmed")
        || lower.contains("uncertain")
}

fn stale_attention_reason(kind: &str, is_worker: bool) -> String {
    if kind == "approval" && is_worker {
        "Reported worker approval could not be verified as a live actionable decision here. Refresh to check or inspect the worker thread on the host."
            .into()
    } else {
        "Reported attention has no matching live open decision on the host (may be stale). Refresh to verify."
            .into()
    }
}

fn push_deduped_card(items: &mut Vec<DecisionCard>, card: DecisionCard) {
    if let Some(tid) = card.target.thread_id.as_deref()
        && !card.target.request_id.is_empty()
        && let Some(existing) = items.iter_mut().find(|existing| {
            existing.id.owner != DecisionOwner::WorkerPermission
                && card.id.owner != DecisionOwner::WorkerPermission
                && existing.target.thread_id.as_deref() == Some(tid)
                && existing.target.environment_id == card.target.environment_id
                && existing.target.request_id == card.target.request_id
        })
    {
        if card.availability.is_actionable() && !existing.availability.is_actionable() {
            *existing = card;
        }
        return;
    }
    items.push(card);
}

fn sanitize_error_detail(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Could not reach Tot host.".into();
    }
    let single_line: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    if single_line.chars().count() > 140 {
        let head: String = single_line.chars().take(139).collect();
        format!("{head}…")
    } else {
        single_line
    }
}

fn is_boilerplate_summary(summary: &str) -> bool {
    let lower = summary.trim().to_ascii_lowercase();
    lower == "tot chat is waiting for your decision"
        || lower == "tot chat is waiting for your decision."
        || lower == "waiting for your decision"
        || lower == "waiting for your decision."
}

fn is_generic_title(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed.eq_ignore_ascii_case("question from tot")
        || trimmed.eq_ignore_ascii_case("worker question")
}

// ---------------------------------------------------------------------------
// Native Inset Decision Cards UI (theme-aware via `appearance::ThemeColors`)
// ---------------------------------------------------------------------------

fn lbl(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color)
}

fn glyph(i: &'static rune::Icon, size: f32, color: Color) -> El {
    icon(i, size).color(color)
}

fn private_fields() -> [TextEdit; 2] {
    [TextEdit::new("").secure(), TextEdit::new("").secure()]
}

impl DecisionState {
    fn answer_private(&mut self, id: &str, decline: bool) {
        if !self.can_answer || self.private_job.is_pending() { return; }
        let Some(card) = self.private_requests.iter().find(|r| r.id == id).cloned() else { return; };
        let Some(fields) = self.private_fields.get_mut(id) else { return; };
        if !decline && !card.handoff && (fields[1].text.is_empty() ||
            (card.username && fields[0].text.is_empty())) { return; }
        let [mut user, mut value] = std::mem::replace(fields, private_fields());
        let username = std::mem::take(&mut user.text);
        let secret = std::mem::take(&mut value.text);
        self.private_error = None;
        let host = self.host.clone();
        self.private_job.request((), move |_| {
            let ok = host.answer_private(&card, decline, username, secret);
            (card.id, ok)
        });
    }
}

pub fn private_card<S: 'static>(
    state: &DecisionState, main: bool, thread: Option<&str>, width: f32, c: &ThemeColors,
    access: impl Fn(&mut S) -> &mut DecisionState + Copy + 'static,
) -> Option<El> {
    if !state.can_answer { return None; }
    let card = state.private_requests.iter().find(|r|
        (main && r.main) || thread == Some(r.thread_id.as_str()))?;
    let fields = state.private_fields.get(&card.id)?;
    let busy = state.private_job.is_pending();
    let title = if card.kind == "secret" { card.title.clone() } else { format!("Sign in to {}", card.origin) };
    let detail = if card.handoff { "Enter details privately in the browser, then hand the tab back to Tot." }
        else if card.kind == "secret" { &card.reason } else { "Send once to this site. Your details stay out of chat." };
    let mut body = col().key(format!("private/{}", card.id)).w(width).px(12.).py(12.).gap(8.)
        .fill(c.panel).radius(12.).border(1., c.edge)
        .child(lbl(&title, TITLE, c.text).wrap_anywhere())
        .child(lbl(detail, META, c.muted).wrap_anywhere());
    if !card.handoff {
        for (index, field) in fields.iter().enumerate().skip(usize::from(!card.username)) {
            let hint = if index == 0 { "Username or email" } else if card.kind == "code" { "One-time code" }
                else if card.kind == "secret" { "Private value" } else { "Password" };
            let edit = card.id.clone();
            let submit = edit.clone();
            body = body.child(text_input(field, BODY).single_line().secure()
                .key(format!("private/{edit}/{index}")).label(hint).placeholder(hint, c.muted)
                .color(c.text).w_full().max_len(if index == 0 { 254 } else { 2048 }).disabled(busy)
                .on_edit(move |s: &mut S| &mut access(s).private_fields.entry(edit.clone()).or_insert_with(private_fields)[index])
                .on_submit(move |s: &mut S, _| access(s).answer_private(&submit, false)));
        }
    }
    if state.private_error.as_ref() == Some(&card.id) {
        body = body.child(lbl("Couldn’t confirm this request. Check the page and try again.", META, c.muted));
    }
    let cancel = card.id.clone();
    let send = cancel.clone();
    let action = if card.handoff { "Open privately" } else if card.kind == "secret" { "Save once" } else { "Sign in" };
    Some(body.child(row().gap(6.)
        .child(secondary_button("private-cancel", "Decline", "Decline request", 28., busy, c,
            move |s| access(s).answer_private(&cancel, true)))
        .child(secondary_button("private-submit", action, action, 28., busy, c,
            move |s| access(s).answer_private(&send, false)))))
}

fn secondary_button<S>(
    key: impl Into<String>,
    label_text: &str,
    a11y_label: impl Into<String>,
    hit_h: f32,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El
where
    S: 'static,
{
    let mut btn = row()
        .key(key.into())
        .min_h(hit_h)
        .px(10.)
        .gap(5.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .fill(c.pill)
        .border_gradient(1., c.edge_top, c.edge)
        .role("button")
        .label(a11y_label.into())
        .focusable(true)
        .disabled(disabled)
        .child(lbl(
            label_text,
            META,
            if disabled { c.muted } else { c.text },
        ));
    if !disabled {
        btn = btn
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .on_press(on_press);
    }
    btn
}

fn render_notice_bar<S, A>(
    key: String,
    idx: usize,
    notice: &DecisionNotice,
    c: &ThemeColors,
    narrow: bool,
    access: A,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
{
    let (bg, fg, glyph_icon) = match notice.kind {
        NoticeKind::Success => (c.working_bg, c.working, &icons::STATUS_DONE),
        NoticeKind::Warning => (c.paused_bg, c.paused, &icons::STATUS_PAUSED),
    };
    row()
        .key(key)
        .w_full()
        .px(12.)
        .py(8.)
        .gap(8.)
        .items_center()
        .radius(10.)
        .continuous_corners()
        .fill(bg)
        .border(1., fg.alpha(0.24))
        .child(glyph(glyph_icon, 13., fg))
        .child(lbl(&notice.message, META, fg).grow(1.).shrink().min_w(0.).wrap())
        .child(
            row()
                .min_h(if narrow { 36. } else { 24. })
                .px(8.)
                .items_center()
                .radius(6.)
                .continuous_corners()
                .hover_fill(c.hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label("Dismiss notice")
                .focusable(true)
                .child(lbl("Dismiss", BADGE, fg))
                .on_press(move |s: &mut S| access(s).dismiss_notice(idx)),
        )
}

fn render_offline_inset<S, A>(
    state: &DecisionState,
    suppressed_offline_count: usize,
    c: &ThemeColors,
    narrow: bool,
    access: A,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
{
    let hit_h = if narrow { 44. } else { 30. };
    let (title, detail) = match (
        state.pending_input_error.as_deref(),
        state.coordinator_error.as_deref(),
    ) {
        (Some(w_err), Some(c_err)) => {
            let w_clean = sanitize_error_detail(w_err);
            let c_clean = sanitize_error_detail(c_err);
            let mut detail = if w_clean == c_clean {
                w_clean
            } else {
                format!("Worker questions and primary decisions couldn’t refresh ({c_clean})")
            };
            if suppressed_offline_count == 1 {
                detail.push_str(" · 1 cached item will update when reconnected.");
            } else if suppressed_offline_count > 1 {
                detail.push_str(&format!(
                    " · {suppressed_offline_count} cached items will update when reconnected."
                ));
            }
            ("Decisions unavailable", detail)
        }
        (Some(w_err), None) => {
            let mut detail = sanitize_error_detail(w_err);
            if detail == "Could not reach the Tot host." {
                detail = "The worker question check did not respond.".to_owned();
            }
            if suppressed_offline_count > 0 {
                detail.push_str(&format!(
                    " · {suppressed_offline_count} cached worker {} will update after a successful check.",
                    if suppressed_offline_count == 1 {
                        "item"
                    } else {
                        "items"
                    }
                ));
            }
            ("Worker questions couldn’t refresh", detail)
        }
        (None, Some(c_err)) => {
            let mut detail = sanitize_error_detail(c_err);
            if suppressed_offline_count > 0 {
                detail.push_str(&format!(
                    " · {suppressed_offline_count} cached primary {} will update when reconnected.",
                    if suppressed_offline_count == 1 {
                        "item"
                    } else {
                        "items"
                    }
                ));
            }
            ("Primary decisions unavailable", detail)
        }
        (None, None) => return el(),
    };

    let refreshing = state.is_refreshing();
    let copy = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .child(lbl(title, LABEL, c.text).w_full().wrap())
        .child(lbl(&detail, META, c.secondary).w_full().wrap());

    let retry = secondary_button(
        "decisions-offline-retry",
        if refreshing { "Retrying…" } else { "Retry" },
        if refreshing {
            "Retrying decision status"
        } else {
            "Retry checking decisions"
        },
        hit_h,
        refreshing,
        c,
        move |s: &mut S| access(s).refresh(),
    );

    row()
        .key("decisions-offline")
        .w_full()
        .px(12.)
        .py(10.)
        .gap(10.)
        .items_center()
        .radius(10.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .child(glyph(&icons::STATUS_PAUSED, 15., c.paused))
        .child(copy)
        .child(retry)
}

fn render_quiet_unverified_inset<S, A>(
    cards: &[&DecisionCard],
    refreshing: bool,
    c: &ThemeColors,
    narrow: bool,
    access: A,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
{
    let hit_h = if narrow { 44. } else { 30. };
    let unverified_count = cards
        .iter()
        .filter(|card| matches!(card.availability, DecisionAvailability::Unverified(_)))
        .count();
    let total = cards.len();

    let (title, detail) = if total == 1 {
        let card = cards[0];
        let label_title = if is_generic_title(&card.title) {
            match &card.availability {
                DecisionAvailability::Unverified(_) => "Checking pending status".to_owned(),
                _ => "Decision unavailable on host".to_owned(),
            }
        } else {
            card.title.clone()
        };
        let reason = match &card.availability {
            DecisionAvailability::Unverified(msg) | DecisionAvailability::NotActionable(msg) => {
                sanitize_error_detail(msg)
            }
            _ => "Refresh to verify current status.".to_owned(),
        };
        (label_title, reason)
    } else {
        let mut projects: Vec<&str> = Vec::new();
        for card in cards {
            if let Some(project) = card.target.project_title.as_deref()
                && !projects.contains(&project)
            {
                projects.push(project);
            }
        }
        let heading = if unverified_count == total {
            format!("Checking {total} pending items")
        } else if unverified_count == 0 {
            format!("{total} unavailable items on host")
        } else {
            format!("{total} unverified items on host")
        };
        let detail = if projects.is_empty() {
            "Waiting for verified status from the host.".to_owned()
        } else {
            format!("{} · Waiting for verified status.", projects.join(", "))
        };
        (heading, detail)
    };

    let copy = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .child(lbl(&title, LABEL, c.text).w_full().wrap())
        .child(lbl(&detail, META, c.secondary).w_full().wrap());

    let check_btn = secondary_button(
        "decisions-unverified-check",
        if refreshing { "Checking…" } else { "Check status" },
        "Check decision status",
        hit_h,
        refreshing,
        c,
        move |s: &mut S| access(s).refresh(),
    );

    row()
        .key("decisions-unverified")
        .w_full()
        .px(12.)
        .py(10.)
        .gap(10.)
        .items_center()
        .radius(10.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .child(glyph(&icons::STATUS_QUEUED, 14., c.muted))
        .child(copy)
        .child(check_btn)
}

fn render_stale_attention_inset<S, A, O>(
    stale: &[StaleAttentionNotice],
    refreshing: bool,
    c: &ThemeColors,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let hit_h = if narrow { 44. } else { 30. };
    let (title, detail) = if stale.len() == 1 {
        let notice = &stale[0];
        let mut who = notice.project_name.clone();
        if let Some(worker) = &notice.worker_title {
            who.push_str(" · ");
            who.push_str(worker);
        }
        (
            format!("Unverified attention · {who}"),
            notice.reason.clone(),
        )
    } else {
        let mut projects: Vec<&str> = Vec::new();
        for n in stale {
            if !projects.contains(&n.project_name.as_str()) {
                projects.push(&n.project_name);
            }
        }
        (
            format!("{} unverified attention notices", stale.len()),
            format!(
                "{} · No matching live decision was returned by the host.",
                projects.join(", ")
            ),
        )
    };

    let copy = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .child(lbl(&title, LABEL, c.secondary).w_full().wrap())
        .child(lbl(&detail, META, c.muted).w_full().wrap());

    let mut actions = row().gap(6.).items_center();
    if stale.len() == 1
        && let (Some(open), Some(tid)) = (&on_open_thread, &stale[0].thread_id)
    {
        let target = DecisionTarget {
            environment_id: None,
            thread_id: Some(tid.clone()),
            run_id: stale[0].run_id.clone(),
            request_id: String::new(),
            project_id: Some(stale[0].project_id.clone()),
            project_title: Some(stale[0].project_name.clone()),
        };
        let open_cb = open.clone();
        actions = actions.child(secondary_button(
            "stale-attention-inspect",
            "Inspect",
            "Inspect thread",
            hit_h,
            false,
            c,
            move |s: &mut S| open_cb(s, &target),
        ));
    }
    actions = actions.child(secondary_button(
        "stale-attention-check",
        if refreshing { "Checking…" } else { "Check status" },
        "Check decision status",
        hit_h,
        refreshing,
        c,
        move |s: &mut S| access(s).refresh(),
    ));

    row()
        .key("stale-attention-summary")
        .w_full()
        .px(12.)
        .py(10.)
        .gap(10.)
        .items_center()
        .radius(10.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .child(glyph(&icons::STATUS_QUEUED, 14., c.muted))
        .child(copy)
        .child(actions)
}

/// Renders the native inset Decisions section for `In flight` using the default Tot theme
/// for `dark`. Prefer [`decision_section_themed`] when an active [`ThemeColors`] is available.
#[cfg(test)]
pub fn decision_section<S, A, O>(
    state: &DecisionState,
    catalog: &Catalog,
    dark: bool,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> Option<El>
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let c = ThemeColors::new(dark);
    decision_section_themed(state, catalog, &c, narrow, access, on_open_thread)
}

/// Renders the native inset Decisions section for `In flight` using the active Rune theme tokens.
///
/// Returns `None` when there are no open decisions, notices, stale-attention notices,
/// or fetch errors.
pub fn decision_section_themed<S, A, O>(
    state: &DecisionState,
    catalog: &Catalog,
    c: &ThemeColors,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> Option<El>
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let both_offline =
        state.pending_input_error.is_some() && state.coordinator_error.is_some();
    // An isolated worker-query failure is only relevant when we have a worker question
    // or the catalog reports one. Ordinary running workers do not imply a lost connection.
    let worker_question_expected = state.items.iter().any(|c| c.id.owner == DecisionOwner::WorkerQuestion)
        || catalog.project_bots.iter().any(|channel| channel.workers.iter()
            .any(|worker| worker.run.attention.as_deref() == Some("question")));
    let has_errors = state.coordinator_error.is_some()
        || (state.pending_input_error.is_some() && worker_question_expected);
    let stale = if both_offline {
        Vec::new()
    } else {
        state.stale_attention_notices(catalog)
    };

    let mut active_cards: Vec<&DecisionCard> = Vec::new();
    let mut suppressed_offline_count = 0usize;
    let mut quiet_unverified: Vec<&DecisionCard> = Vec::new();

    for card in &state.items {
        if state.confirmed.contains(&card.id) {
            continue;
        }
        if card.availability.is_interactive_card() {
            active_cards.push(card);
        } else if matches!(
            card.host_status.as_str(),
            "responding" | "rejected" | "uncertain" | "unknown"
        ) {
            // Historic / previously-submitted / rejected host entries (not locally in flight):
            // non-actionable and intentionally quiet in both In flight and the thread drawer.
            continue;
        } else {
            let source_offline = match card.id.owner {
                DecisionOwner::WorkerQuestion => state.pending_input_error.is_some(),
                DecisionOwner::Coordinator | DecisionOwner::WorkerPermission => state.coordinator_error.is_some(),
            };
            if source_offline {
                suppressed_offline_count += 1;
            } else {
                quiet_unverified.push(card);
            }
        }
    }

    if active_cards.is_empty()
        && quiet_unverified.is_empty()
        && state.notices.is_empty()
        && stale.is_empty()
        && !has_errors
    {
        return None;
    }

    let hit_h = if narrow { 44. } else { 28. };
    let mut section = col()
        .key("decisions-section")
        .w_full()
        .max_w(720.)
        .pb(12.)
        .gap(10.);

    // Show the section heading only when there are genuine interactive decisions.
    // Offline/unverified states render their own compact inset card with a single retry action,
    // avoiding false urgency ("Needs your decision") and duplicate refresh controls.
    if !active_cards.is_empty() {
        let live_count = state.live_decision_count();
        let heading_label = if live_count > 0 {
            "Needs your decision"
        } else {
            "Decisions"
        };
        let mut heading = row()
            .w_full()
            .px(2.)
            .gap(8.)
            .items_center()
            .child(lbl(heading_label, SECTION, c.muted));
        if live_count > 0 {
            heading = heading.child(
                el().min_w(18.)
                    .h(18.)
                    .px(5.)
                    .center()
                    .radius(6.)
                    .continuous_corners()
                    .fill(c.waiting_bg)
                    .child(lbl(&live_count.to_string(), BADGE, c.waiting)),
            );
        }
        let refreshing = state.is_refreshing();
        heading = heading.child(el().grow(1.)).child(secondary_button(
            "decisions-refresh",
            if refreshing { "Checking…" } else { "Refresh" },
            if refreshing {
                "Checking decisions"
            } else {
                "Refresh decisions"
            },
            hit_h,
            refreshing,
            c,
            move |s: &mut S| access(s).refresh(),
        ));
        section = section.child(heading);
    }

    // Ephemeral confirmation/warning notices
    for (idx, notice) in state.notices.iter().enumerate() {
        section = section.child(render_notice_bar(
            format!("decision-notice/{idx}"),
            idx,
            notice,
            c,
            narrow,
            access,
        ));
    }

    // Single compact theme-aware inset state when one or both decision sources are offline
    if has_errors {
        section = section.child(render_offline_inset(
            state,
            suppressed_offline_count,
            c,
            narrow,
            access,
        ));
    }

    // Genuine distinct interactive decisions (actionable, read-only live, sending, or uncertain)
    for card in &active_cards {
        section = section.child(render_decision_card(
            state,
            card,
            c,
            narrow,
            None,
            access,
            on_open_thread.clone(),
        ));
    }

    // Compact deduplicated inset status for online unverified / non-actionable items
    if !quiet_unverified.is_empty() {
        section = section.child(render_quiet_unverified_inset(
            &quiet_unverified,
            state.is_refreshing(),
            c,
            narrow,
            access,
        ));
    }

    // Compact quiet inset notice for stale/phantom attention reported by /api/act-as
    if !stale.is_empty() {
        section = section.child(render_stale_attention_inset(
            &stale,
            state.is_refreshing(),
            c,
            narrow,
            access,
            on_open_thread,
        ));
    }

    Some(section)
}

/// Renders a compact inset response drawer pinned above the composer using the default Tot
/// theme for `dark`. Prefer [`decision_drawer_themed`] when an active [`ThemeColors`] is available.
#[cfg(test)]
pub fn decision_drawer<S, A, O>(
    state: &DecisionState,
    scope: DrawerScope,
    width: f32,
    dark: bool,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> Option<El>
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let c = ThemeColors::new(dark);
    decision_drawer_themed(state, scope, width, &c, narrow, access, on_open_thread)
}

/// Renders a compact inset response drawer pinned above the composer in Tot chat,
/// project chat, or a worker thread using the active Rune theme tokens.
///
/// Shares the exact same `DecisionState` as `decision_section_themed` (In flight), so submitting
/// or approving here immediately clears the decision in both views.
pub fn decision_drawer_themed<S, A, O>(
    state: &DecisionState,
    scope: DrawerScope,
    width: f32,
    c: &ThemeColors,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> Option<El>
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let matching = state.items_for_scope(&scope);
    if matching.is_empty() && state.notices.is_empty() {
        return None;
    }

    let hit_h = if narrow { 44. } else { 26. };
    let mut drawer = col()
        .key("decision-drawer")
        .w(width)
        .pb(6.)
        .gap(6.);

    // Brief dismissible confirmation/warning banner when a decision was just answered.
    if let Some((idx, notice)) = state.notices.iter().enumerate().next_back() {
        drawer = drawer.child(render_notice_bar(
            format!("drawer-notice/{idx}"),
            idx,
            notice,
            c,
            narrow,
            access,
        ));
    }

    if matching.is_empty() {
        return Some(drawer);
    }

    let pos = state
        .drawer_selected
        .as_ref()
        .and_then(|sel| matching.iter().position(|card| &card.id == sel))
        .unwrap_or(0);
    let current = matching[pos];
    let total = matching.len();

    if state.drawer_collapsed {
        let preview = current.questions.first().map_or(current.title.as_str(), |q| &q.question);
        let icon_color = if current.needs_attention() {
            c.waiting
        } else if matches!(current.availability, DecisionAvailability::Uncertain(_)) {
            c.paused
        } else {
            c.secondary
        };
        let mut bar = row()
            .key(format!("drawer-bar/{}", current.id.stable_key()))
            .w_full()
            .min_h(if narrow { 44. } else { 38. })
            .px(12.)
            .py(6.)
            .gap(8.)
            .items_center()
            .radius(10.)
            .continuous_corners()
            .fill(c.card)
            .border_gradient(1., c.edge_top, c.edge)
            .shadow(1., 3., c.shadow)
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label(format!("Show request: {preview}"))
            .focusable(true)
            .on_press(move |s: &mut S| access(s).set_drawer_collapsed(false))
            .child(glyph(&icons::STATUS_WAITING, 13., icon_color))
            .child(
                lbl(preview, LABEL, c.text)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
            );
        if total > 1 {
            bar = bar.child(lbl(&format!("{}/{}", pos + 1, total), META, c.muted));
        }
        bar = bar.child(glyph(&icons::CHEVRON_UP, 12., c.muted));
        return Some(drawer.child(bar));
    }

    // Expanded compact drawer header bar (paging + collapse) above the card
    let mut chrome = row().gap(4.).items_center();
    if total > 1 {
        let prev_scope = scope.clone();
        let next_scope = scope.clone();
        chrome = chrome
            .child(
                row()
                    .key("drawer-prev")
                    .min_h(hit_h)
                    .px(7.)
                    .items_center()
                    .radius(6.)
                    .continuous_corners()
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .cursor(Cursor::Pointer)
                    .role("button")
                    .label("Previous decision")
                    .focusable(true)
                    .child(glyph(&icons::CHEVRON_LEFT, 12., c.secondary))
                    .on_press(move |s: &mut S| access(s).select_drawer_relative(&prev_scope, -1)),
            )
            .child(lbl(&format!("{}/{}", pos + 1, total), META, c.muted))
            .child(
                row()
                    .key("drawer-next")
                    .min_h(hit_h)
                    .px(7.)
                    .items_center()
                    .radius(6.)
                    .continuous_corners()
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .cursor(Cursor::Pointer)
                    .role("button")
                    .label("Next decision")
                    .focusable(true)
                    .child(glyph(&icons::CHEVRON_RIGHT, 12., c.secondary))
                    .on_press(move |s: &mut S| access(s).select_drawer_relative(&next_scope, 1)),
            );
    }
    chrome = chrome.child(
        row()
            .key("drawer-collapse")
            .min_h(hit_h)
            .px(8.)
            .gap(4.)
            .items_center()
            .radius(6.)
            .continuous_corners()
            .fill(c.pill)
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label("Collapse decision drawer")
            .focusable(true)
            .child(glyph(&icons::CHEVRON_DOWN, 11., c.muted))
            .on_press(move |s: &mut S| access(s).set_drawer_collapsed(true)),
    );

    // Inside an exact worker thread drawer we're already viewing that thread, so omit "Open thread".
    let open_cb = if matches!(scope, DrawerScope::Thread { .. }) {
        None
    } else {
        on_open_thread
    };

    drawer = drawer.child(render_decision_card(
        state,
        current,
        c,
        narrow,
        Some(chrome),
        access,
        open_cb,
    ));
    Some(drawer)
}

fn render_decision_card<S, A, O>(
    state: &DecisionState,
    card: &DecisionCard,
    c: &ThemeColors,
    narrow: bool,
    chrome: Option<El>,
    access: A,
    on_open_thread: Option<O>,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let hit_h = if narrow { 44. } else { 32. };
    let compact = chrome.is_some();
    let is_question = card.kind == DecisionKind::Question;
    let actionable = card.availability.is_actionable();
    let live_pending = card.availability.is_live_pending();

    let (pill_bg, pill_fg, pill_icon, pill_text) = match &card.availability {
        DecisionAvailability::Actionable | DecisionAvailability::MissingScope => (
            c.waiting_bg,
            c.waiting,
            &icons::STATUS_WAITING,
            card.badge_label(),
        ),
        DecisionAvailability::Responding => {
            (c.pill, c.secondary, &icons::SENDING, "Response pending")
        }
        DecisionAvailability::Unverified(_) => {
            (c.pill, c.secondary, &icons::STATUS_QUEUED, "Checking status")
        }
        DecisionAvailability::Uncertain(_) => (
            c.paused_bg,
            c.paused,
            &icons::STATUS_PAUSED,
            "Needs verification",
        ),
        DecisionAvailability::NotActionable(_) => {
            (c.pill, c.muted, &icons::STATUS_IDLE, "Unavailable")
        }
    };

    let mut status = row()
        .h(20.)
        .px(6.)
        .gap(5.)
        .items_center()
        .radius(6.)
        .continuous_corners()
        .fill(pill_bg)
        .role("status")
        .label(pill_text)
        .help(pill_text)
        .child(glyph(pill_icon, 11., pill_fg));
    if !live_pending {
        status = status.child(lbl(pill_text, BADGE, pill_fg));
    }
    let source = if is_question && card.id.owner == DecisionOwner::WorkerQuestion && !is_generic_title(&card.title) {
        match &card.target.project_title {
            Some(project) if project != &card.title => format!("{project} · {}", card.title),
            _ => card.title.clone(),
        }
    } else {
        card.target.project_title.clone().unwrap_or_else(|| {
            if card.id.owner == DecisionOwner::Coordinator { "Tot".into() } else { "Project work".into() }
        })
    };
    let mut header = row().w_full().gap(7.).items_center().child(if is_question {
        glyph(&icons::STATUS_WAITING, 13., if card.needs_attention() { c.waiting } else { c.muted })
    } else {
        status
    });
    header = header.child(
        lbl(&source, META, c.secondary).grow(1.).shrink().min_w(0.).max_lines(1),
    );
    if let Some(chrome) = chrome {
        header = header.child(chrome);
    }

    let top_edge = if matches!(card.availability, DecisionAvailability::Uncertain(_)) {
        c.paused.alpha(0.35)
    } else if live_pending && card.kind == DecisionKind::Approval {
        c.waiting.alpha(0.28)
    } else {
        c.edge_top
    };

    let mut body = col()
        .key(format!("decision/{}", card.id.stable_key()))
        .w_full()
        .padding(if compact { 12. } else { 14. })
        .gap(if compact { 8. } else { 10. })
        .radius(12.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., top_edge, c.edge)
        .shadow(1., 3., c.shadow)
        .child(header);

    let mut prompts = col().w_full().gap(10.);
    if !is_question || card.questions.is_empty() {
        prompts = prompts.child(lbl(&card.title, TITLE, c.text).w_full().wrap());
    }
    if card.id.owner == DecisionOwner::WorkerPermission {
        let target = &card.target;
        let context = format!("{} · {} · {} · {}",
            target.environment_id.as_deref().unwrap_or_default(),
            target.project_id.as_deref().unwrap_or_default(),
            target.thread_id.as_deref().unwrap_or_default(),
            target.run_id.as_deref().unwrap_or_default(),
        );
        prompts = prompts.child(lbl(&context, META, c.secondary).w_full().wrap_anywhere().selectable(true));
    }
    let mut question_context = None;
    if let Some(summary) = &card.summary
        && (card.id.owner == DecisionOwner::WorkerPermission || summary.trim() != card.title.trim())
        && !(is_question && (is_boilerplate_summary(summary)
            || card.questions.iter().any(|q| q.question.trim() == summary.trim())))
    {
        let context = lbl(summary, BODY, c.prose).w_full().wrap_anywhere().selectable(true);
        if compact && is_question && !card.questions.is_empty() {
            question_context = Some(context);
        } else {
            prompts = prompts.child(context);
        }
    }

    if card.schema_changed {
        body = body.child(
            row()
                .w_full()
                .px(10.)
                .py(7.)
                .gap(7.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.paused_bg)
                .border(1., c.paused.alpha(0.28))
                .child(glyph(&icons::STATUS_PAUSED, 12., c.paused))
                .child(
                    lbl(
                        "These questions changed on the host. Review them before sending.",
                        META,
                        c.paused,
                    )
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .wrap(),
                ),
        );
    }

    if is_question {
        for question in &card.questions {
            let mut prompt = lbl(&question.question, TITLE, c.text).w_full().wrap_anywhere().selectable(true);
            if compact {
                // Keep the first choices or text field visible. The outer
                // drawer still scrolls through extra answers and questions.
                let lines = match (narrow, question.options.is_empty()) {
                    (true, false) => 4.,
                    (false, false) => 6.,
                    (true, true) => 7.,
                    (false, true) => 10.,
                };
                prompt = col()
                    .key(format!("question-prompt/{}/{}", card.id.stable_key(), question.id))
                    .w_full().min_h(0.).max_h(lines * TITLE_LINE).gap(10.)
                    .scroll(ScrollSpec { stick_bottom: false }).scroll_edge_fade(8.)
                    .children(question_context.take())
                    .child(prompt);
            }
            prompts = prompts.child(render_question(
                state, &card.id, question, prompt, actionable, c, narrow, access,
            ));
        }
    }
    if compact && (is_question || card.id.owner == DecisionOwner::WorkerPermission) {
        prompts = col()
            .key(format!("decision-body/{}", card.id.stable_key()))
            .w_full()
            .max_h(if narrow { 200. } else { 260. })
            .min_h(0.)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(prompts);
    }
    body = body.child(prompts);

    // Status / scope / error notes
    match &card.availability {
        DecisionAvailability::MissingScope => {
            body = body.child(
                lbl(
                    "This connection can view requests but can’t answer them.",
                    META,
                    c.muted,
                )
                .w_full()
                .wrap(),
            );
        }
        DecisionAvailability::Unverified(msg) | DecisionAvailability::NotActionable(msg) => {
            body = body.child(lbl(&sanitize_error_detail(msg), META, c.secondary).w_full().wrap());
        }
        DecisionAvailability::Uncertain(msg) => {
            body = body.child(
                row()
                    .w_full()
                    .px(10.)
                    .py(7.)
                    .gap(7.)
                    .items_center()
                    .radius(8.)
                    .continuous_corners()
                    .fill(c.paused_bg)
                    .border(1., c.paused.alpha(0.28))
                    .child(glyph(&icons::STATUS_PAUSED, 12., c.paused))
                    .child(
                        lbl(&sanitize_error_detail(msg), META, c.paused)
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .wrap(),
                    ),
            );
        }
        DecisionAvailability::Responding => {}
        DecisionAvailability::Actionable => {
            if let Some(err) = card.host_error.as_deref() {
                body = body.child(
                    lbl(&sanitize_error_detail(err), META, c.paused)
                        .w_full()
                        .wrap(),
                );
            }
        }
    }

    if let Some(err) = state.error_for(&card.id)
        && !matches!(&card.availability, DecisionAvailability::Uncertain(_))
        && card.host_error.as_deref() != Some(err.message.as_str())
    {
        body = body.child(
            row()
                .w_full()
                .px(10.)
                .py(7.)
                .gap(7.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.26))
                .child(glyph(&icons::STATUS_FAILED, 12., c.waiting))
                .child(
                    lbl(&sanitize_error_detail(&err.message), META, c.waiting)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .wrap(),
                ),
        );
    }

    // Action bar
    let mut actions = row().w_full().gap(8.).items_center();
    let can_open = card.target.thread_id.is_some() && card.target.project_id.is_some();
    let has_open = on_open_thread.is_some() && can_open;
    if let Some(open) = on_open_thread
        && can_open
    {
        let target = card.target.clone();
        actions = actions.child(secondary_button(
            format!("decision-open/{}", card.id.stable_key()),
            "Open thread",
            "Open thread",
            hit_h,
            false,
            c,
            move |s: &mut S| open(s, &target),
        ));
    }
    actions = actions.child(el().grow(1.));

    let needs_check = matches!(
        card.availability,
        DecisionAvailability::Unverified(_)
            | DecisionAvailability::Uncertain(_)
            | DecisionAvailability::NotActionable(_)
    );
    let has_retryable_err =
        state.error_for(&card.id).is_some_and(|e| !e.ambiguous) && actionable;

    if needs_check {
        let id = card.id.clone();
        let refreshing = state.is_refreshing();
        actions = actions.child(secondary_button(
            format!("decision-check/{}", card.id.stable_key()),
            if refreshing { "Checking…" } else { "Check status" },
            "Check status",
            hit_h,
            refreshing,
            c,
            move |s: &mut S| access(s).check_status(&id),
        ));
    } else if card.kind == DecisionKind::Approval {
        for &choice in &card.allowed_decisions {
            let primary = choice == ApprovalChoice::AcceptOnce;
            let id = card.id.clone();
            let mut btn = row()
                .key(format!(
                    "decision-approve/{}/{}",
                    card.id.stable_key(),
                    choice.wire_value()
                ))
                .min_h(hit_h)
                .px(if narrow { 10. } else { 12. })
                .items_center()
                .radius(8.)
                .continuous_corners()
                .role("button")
                .label(choice.label())
                .focusable(true)
                .disabled(!actionable);
            if actionable {
                let worker = (card.id.owner == DecisionOwner::WorkerPermission)
                    .then(|| (card.target.clone(), card.summary.clone()));
                btn = btn.cursor(Cursor::Pointer).on_press(move |s: &mut S| {
                    let state = access(s);
                    if let Some((target, summary)) = &worker
                        && !state.items.iter().any(|item| item.id == id && &item.target == target && &item.summary == summary)
                    {
                        return;
                    }
                    state.submit_approval(&id, choice);
                });
            }
            if primary && actionable {
                btn = btn
                    .fill(c.action)
                    .gradient(c.action_top, c.action)
                    .child(lbl(choice.label(), LABEL, c.on_action));
            } else {
                btn = btn
                    .fill(c.pill)
                    .border_gradient(1., c.edge_top, c.edge)
                    .child(lbl(
                        choice.label(),
                        LABEL,
                        if actionable { c.text } else { c.muted },
                    ));
                if actionable {
                    btn = btn.hover_fill(c.hover);
                }
            }
            actions = actions.child(btn);
        }
    } else if !matches!(card.availability, DecisionAvailability::MissingScope) {
        let ready = state.can_submit_question(&card.id);
        let id = card.id.clone();
        let sending = matches!(card.availability, DecisionAvailability::Responding);
        let button_text = if has_retryable_err {
            "Retry answer"
        } else {
            "Send answer"
        };
        let mut submit = row()
            .key(format!("decision-submit/{}", card.id.stable_key()))
            .h(hit_h)
            .items_center()
            .justify_center()
            .role("button")
            .label(button_text)
            .focusable(true)
            .disabled(!ready);
        let face = row()
            .h(if narrow { 32. } else { 28. })
            .px(12.)
            .items_center()
            .justify_center()
            .radius(8.)
            .continuous_corners();
        if ready {
            submit = submit
                .cursor(Cursor::Pointer)
                .child(face.fill(c.text).hover_fill(c.text.alpha(0.88))
                    .child(lbl(button_text, LABEL, c.card)))
                .on_press(move |s: &mut S| access(s).submit_question(&id));
        } else {
            submit = submit
                .child(face.fill(c.pill).border_gradient(1., c.edge_top, c.edge)
                    .child(lbl(button_text, LABEL, c.muted)));
        }
        if sending {
            submit = submit.role("status").label("Answer pending");
        }
        actions = actions.child(submit);
    }

    if is_question && matches!(card.availability, DecisionAvailability::MissingScope) && !has_open {
        body
    } else {
        body.child(actions)
    }
}

#[allow(clippy::too_many_arguments)]
fn render_question<S, A>(
    state: &DecisionState,
    decision_id: &DecisionId,
    question: &DecisionQuestion,
    prompt: El,
    enabled: bool,
    c: &ThemeColors,
    narrow: bool,
    access: A,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
{
    let mut block = col()
        .key(format!("q/{}/{}", decision_id.stable_key(), question.id))
        .w_full()
        .gap(7.)
        .child(prompt);
    let edit = state.custom_input(decision_id, &question.id);
    let typing = question.allows_custom() && if question.initial_answer.is_some() {
        !edit.text.is_empty()
    } else {
        !edit.text.trim().is_empty()
    };

    if !question.options.is_empty() {
        if question.is_multi_select() {
            block = block.child(lbl("Select all that apply.", META, c.secondary));
        }
        let mut opts = col().w_full().gap(1.);
        for (idx, option) in question.options.iter().enumerate() {
            let value = option.answer_value().to_owned();
            let selected = !typing && state.is_option_selected(decision_id, &question.id, &value);
            let multi = question.is_multi_select();
            let id = decision_id.clone();
            let qid = question.id.clone();
            let val_for_click = value.clone();

            let indicator = if selected {
                el().size(14., 14.)
                    .radius(if multi { 4. } else { 7. })
                    .center()
                    .fill(c.text)
                    .child(glyph(&icons::CHECK, 10., c.card))
            } else {
                el().size(14., 14.)
                    .radius(if multi { 4. } else { 7. })
                    .border(1., c.muted)
            }.mt(2.);

            let mut copy = col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(2.)
                .child(lbl(&option.label, LABEL, c.text).w_full().wrap());
            if let Some(desc) = option
                .description
                .as_deref()
                .filter(|d| !d.trim().is_empty() && d.trim() != option.label.trim())
            {
                copy = copy.child(lbl(desc, META, c.secondary).w_full().wrap());
            }

            let mut opt_row = row()
                .key(format!(
                    "opt/{}/{}/{}",
                    decision_id.stable_key(),
                    question.id,
                    idx
                ))
                .w_full()
                .min_h(if narrow { 44. } else { 30. })
                .px(8.)
                .py(5.)
                .gap(8.)
                .items_start()
                .radius(8.)
                .continuous_corners()
                .role(if multi { "checkbox" } else { "radio" })
                .checked(selected)
                .label(option.label.clone())
                .focusable(true)
                .disabled(!enabled)
                .child(indicator)
                .child(copy);
            if selected {
                opt_row = opt_row.fill(c.active);
            }
            if enabled {
                opt_row = opt_row
                    .hover_fill(if selected { c.active } else { c.well_hover })
                    .cursor(Cursor::Pointer)
                    .on_press(move |s: &mut S| {
                        access(s).toggle_option(&id, &qid, &val_for_click, multi);
                    });
            }
            opts = opts.child(opt_row);
        }
        block = block.child(opts);
    }

    if question.allows_custom() {
        let id = decision_id.clone();
        let qid = question.id.clone();
        let enter_id = id.clone();
        let enter_qid = qid.clone();
        let placeholder = if !question.options.is_empty() {
            "Or type your own answer"
        } else if question.is_required() {
            "Your answer"
        } else {
            "Your answer (optional)"
        };
        let input_box = row()
            .w_full()
            .min_h(if narrow { 44. } else { 34. })
            .px(9.)
            .py(6.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(c.composer)
            .border_gradient(1., c.edge_top, c.edge)
            .child(
                auto_grow(text_input(edit, BODY)
                    .w_full()
                    .wrap_anywhere()
                    .key(format!("input/{}/{}", decision_id.stable_key(), question.id))
                    .label(format!("Answer to {}", question.question))
                    .color(c.text)
                    .placeholder(placeholder, c.muted)
                    .disabled(!enabled)
                    .max_len(MAX_ANSWER_CHARS)
                    .on_submit(move |s: &mut S, _| {
                        if enabled {
                            access(s).custom_input_mut(&enter_id, &enter_qid).insert("\n");
                        }
                    })
                    .on_edit(move |s: &mut S| access(s).custom_input_mut(&id, &qid)),
                    1, 4,
                )
                .grow(1.)
                .min_w(0.),
            );
        block = block.child(input_box);
    }

    block
}

#[cfg(test)]
#[path = "decisions_tests.rs"]
mod tests;
