use crate::host::{
    ApprovalChoice, Catalog, Channel, CoordinatorAnswerReceipt, CoordinatorPendingRequest,
    DecisionQuestion, DecisionsSnapshot, Host, PendingInputReceipt, PendingInputRequest,
    QuestionOption, Run,
};
use rune::{
    Color, El, Latest, Shadow, TextEdit, TextStyle, Waker, col, el, row, text, text_input,
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

const MAX_ANSWER_CHARS: usize = 24_000;

const TITLE: TextStyle = TextStyle::new(14., 600.).lh(19.);
const BODY: TextStyle = TextStyle::new(14., 400.).lh(21.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const SECTION: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const CODE_META: TextStyle = TextStyle::new(11., 400.).lh(15.).mono();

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
    pub host_status: String,
    pub host_error: Option<String>,
    pub availability: DecisionAvailability,
    pub schema_changed: bool,
}

impl DecisionCard {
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
    /// Exact worker or bot thread: shows only decisions whose `target.thread_id` matches.
    Thread(String),
    /// Project channel: shows decisions matching the project ID or any of its thread IDs.
    Project {
        project_id: String,
        thread_ids: Vec<String>,
    },
}

/// Self-contained state for live project/worker questions and primary-agent decisions.
pub struct DecisionState {
    host: Host,
    pub can_answer: bool,
    wake: Option<Waker>,
    refresh_job: Latest<DecisionsSnapshot>,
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
        if let Some(snapshot) = self.refresh_job.take() {
            self.apply_snapshot(snapshot, catalog);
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
    /// confirmed/uncertain attempts, and availability.
    pub fn apply_snapshot(&mut self, snapshot: DecisionsSnapshot, catalog: &Catalog) {
        let mut next_items = Vec::new();
        let mut seen_ids = HashSet::new();

        match snapshot.pending_inputs {
            Ok(requests) => {
                self.loaded_pending_inputs = true;
                self.pending_input_error = None;
                for req in requests {
                    let id = DecisionId::worker(req.key.clone());
                    seen_ids.insert(id.clone());
                    if self.confirmed.contains(&id) {
                        continue;
                    }
                    let card = self.build_worker_card(req, catalog);
                    next_items.push(card);
                }
            }
            Err(error) => {
                self.pending_input_error = Some(error);
                for existing in &self.items {
                    if existing.id.owner == DecisionOwner::WorkerQuestion
                        && !self.confirmed.contains(&existing.id)
                    {
                        seen_ids.insert(existing.id.clone());
                        let mut kept = existing.clone();
                        kept.availability = DecisionAvailability::Unverified(
                            "Could not refresh worker questions. Check status before answering."
                                .into(),
                        );
                        next_items.push(kept);
                    }
                }
            }
        }

        match snapshot.coordinator {
            Ok(status) => {
                self.loaded_coordinator = true;
                self.coordinator_error = None;
                let session = status.session.as_ref();
                for req in status.pending {
                    let id = DecisionId::coordinator(req.key.clone());
                    seen_ids.insert(id.clone());
                    if self.confirmed.contains(&id) {
                        continue;
                    }
                    let card = self.build_coordinator_card(req, session, catalog);
                    next_items.push(card);
                }
            }
            Err(error) => {
                self.coordinator_error = Some(error);
                for existing in &self.items {
                    if existing.id.owner == DecisionOwner::Coordinator
                        && !self.confirmed.contains(&existing.id)
                    {
                        seen_ids.insert(existing.id.clone());
                        let mut kept = existing.clone();
                        kept.availability = DecisionAvailability::Unverified(
                            "Could not refresh coordinator decisions. Check status before answering."
                                .into(),
                        );
                        next_items.push(kept);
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

        let availability = if self.submissions.contains_key(&id) {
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
            blocking: true,
            host_status: req.status,
            host_error: req.error.filter(|s| !s.trim().is_empty()),
            availability,
            schema_changed,
        }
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

        let availability = if self.submissions.contains_key(&id) || req.status == "responding" {
            DecisionAvailability::Responding
        } else if let Some(msg) = self.uncertain.get(&id) {
            DecisionAvailability::Uncertain(msg.clone())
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

        let hash_changed = match (&draft.schema_hash, schema_hash) {
            (Some(old), Some(new)) if old != new => true,
            _ => false,
        };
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

    /// Count of verified live pending decisions (for urgent In flight badges).
    pub fn live_decision_count(&self) -> usize {
        self.items
            .iter()
            .filter(|item| {
                !self.confirmed.contains(&item.id) && item.availability.is_live_pending()
            })
            .count()
    }

    /// Count of decisions this client can actively answer right now.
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
        let mut has_question = false;
        for item in &self.items {
            if self.confirmed.contains(&item.id) || !item.availability.is_live_pending() {
                continue;
            }
            if item.target.thread_id.as_deref() == Some(thread_id) {
                if item.kind == DecisionKind::Approval {
                    return Some("Approval needed");
                }
                has_question = true;
            }
        }
        has_question.then_some("Needs your response")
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

    pub fn is_submitting(&self, id: &DecisionId) -> bool {
        self.submissions.contains_key(id)
    }

    pub fn dismiss_notice(&mut self, index: usize) {
        if index < self.notices.len() {
            self.notices.remove(index);
        }
    }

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

    /// Returns open decisions matching a drawer scope, ordered with coordinator decisions
    /// first in `MainChat`.
    pub fn items_for_scope(&self, scope: &DrawerScope) -> Vec<&DecisionCard> {
        let mut matched: Vec<&DecisionCard> = self
            .items
            .iter()
            .filter(|card| !self.confirmed.contains(&card.id) && matches_scope(card, scope))
            .collect();
        if matches!(scope, DrawerScope::MainChat) {
            matched.sort_by_key(|card| match card.id.owner {
                DecisionOwner::Coordinator => 0u8,
                DecisionOwner::WorkerQuestion => 1u8,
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
            || card.id.owner != DecisionOwner::Coordinator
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
            result: host.answer_coordinator_approval(&key, choice),
        });
        self.submissions.insert(id.clone(), job);
    }

    /// Triggers an explicit host verification check for an uncertain/unverified decision,
    /// or retries a clean retryable question error.
    pub fn retry_or_check(&mut self, id: &DecisionId) {
        let is_retryable_question = self
            .items
            .iter()
            .find(|c| &c.id == id)
            .is_some_and(|c| c.kind == DecisionKind::Question && c.availability.is_actionable())
            && self.submit_errors.get(id).is_some_and(|e| !e.ambiguous)
            && !self.uncertain.contains_key(id);
        if is_retryable_question {
            self.submit_question(id);
        } else {
            self.reconcile_requested.insert(id.clone());
            self.refresh();
        }
    }

    fn finish_submission(&mut self, id: DecisionId, outcome: SubmissionResult) {
        match outcome {
            SubmissionResult::Worker(Ok(PendingInputReceipt::Answered { .. })) => {
                self.confirmed.insert(id.clone());
                self.uncertain.remove(&id);
                self.submit_errors.remove(&id);
                self.drafts.remove(&id);
                self.items.retain(|c| c.id != id);
                self.push_notice(NoticeKind::Success, "Answer sent.");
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
                        "Decision sent."
                    } else {
                        "Answer sent."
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
        DrawerScope::Thread(thread_id) => {
            !thread_id.trim().is_empty()
                && card.target.thread_id.as_deref() == Some(thread_id.as_str())
        }
        DrawerScope::Project {
            project_id,
            thread_ids,
        } => {
            card.target.project_id.as_deref() == Some(project_id.as_str())
                || card
                    .target
                    .thread_id
                    .as_deref()
                    .is_some_and(|tid| thread_ids.iter().any(|t| t == tid))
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

// ---------------------------------------------------------------------------
// Native Inset Decision Cards UI (matching workspace_view.rs)
// ---------------------------------------------------------------------------

struct Palette {
    dark: bool,
    card: Color,
    composer: Color,
    active: Color,
    hover: Color,
    pill: Color,
    edge: Color,
    edge_top: Color,
    edge_soft: Color,
    text: Color,
    prose: Color,
    secondary: Color,
    muted: Color,
    working: Color,
    working_bg: Color,
    waiting: Color,
    waiting_bg: Color,
    action: Color,
    action_top: Color,
    on_action: Color,
    shadow: Color,
    well: Color,
    well_hover: Color,
    well_top: Color,
    well_rim: Color,
    well_shade: Color,
    well_side: Color,
}

impl Palette {
    fn new(dark: bool) -> Self {
        let pick = |light, deep| rune::color::hex(if dark { deep } else { light }).unwrap();
        let black = rune::color::hex("#000000").unwrap();
        Self {
            dark,
            card: pick("#F4F4F2", "#1A1A1C"),
            composer: pick("#FFFFFF", "#19191B"),
            active: pick("#FFFFFF", "#1C1C1F"),
            hover: pick("#E5E5E1", "#18181A"),
            pill: pick("#EAEAE6", "#232326"),
            edge: pick("#DEDDD8", "#242427"),
            edge_top: pick("#E8E7E3", "#333337"),
            edge_soft: pick("#ECEBE7", "#1F1F22"),
            text: pick("#18181B", "#F2F2F4"),
            prose: pick("#2A2A2F", "#D8D8DC"),
            secondary: pick("#5B5B63", "#A3A3A8"),
            muted: pick("#8A8A91", "#76767C"),
            working: pick("#1C805F", "#5CC79E"),
            working_bg: pick("#E3F3EC", "#14251F"),
            waiting: pick("#B42DBA", "#E956EE"),
            waiting_bg: pick("#F8E6F9", "#2A1530"),
            action: pick("#B42DBA", "#E956EE"),
            action_top: pick("#C543CB", "#F07DF4"),
            on_action: pick("#FFFFFF", "#160A17"),
            shadow: if dark {
                black.alpha(0.42)
            } else {
                black.alpha(0.07)
            },
            well: pick("#E8E8E4", "#09090A"),
            well_hover: pick("#DDDDD8", "#141416"),
            well_top: pick("#D2D1CB", "#030304"),
            well_rim: pick("#FFFFFF", "#26262A"),
            well_shade: black.alpha(if dark { 0.62 } else { 0.11 }),
            well_side: black.alpha(if dark { 0.36 } else { 0.05 }),
        }
    }
}

fn lbl(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color)
}

fn well(node: El, c: &Palette, radius: f32) -> El {
    node.fill(c.well)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow {
            x: 0.,
            y: 1.5,
            blur: 3.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.,
            y: 0.,
            blur: 2.,
            spread: 0.,
            color: c.well_side,
            inset: true,
        })
}

fn selected_fill(node: El, c: &Palette) -> El {
    if c.dark {
        node.fill(c.active)
            .border_gradient(1., c.edge_top, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.3))
    } else {
        node.fill(c.active)
            .border_gradient(1., c.edge_soft, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.03))
    }
}

/// Renders the native inset Decisions section for `In flight`.
///
/// Returns `None` when there are no open decisions, notices, stale-attention notices,
/// or fetch errors.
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
    let stale = state.stale_attention_notices(catalog);
    let has_errors = state.pending_input_error.is_some() || state.coordinator_error.is_some();
    if state.items.is_empty() && state.notices.is_empty() && stale.is_empty() && !has_errors {
        return None;
    }

    let c = Palette::new(dark);
    let hit_h = if narrow { 44. } else { 30. };
    let mut section = col()
        .key("decisions-section")
        .w_full()
        .max_w(720.)
        .pb(12.)
        .gap(10.);

    // Section heading + Refresh button
    let live_count = state.live_decision_count();
    let mut heading = row()
        .w_full()
        .px(2.)
        .gap(8.)
        .items_center()
        .child(lbl("Needs your decision", SECTION, c.muted));
    if live_count > 0 {
        heading = heading.child(
            el().min_w(18.)
                .h(18.)
                .px(5.)
                .center()
                .radius(6.)
                .continuous_corners()
                .fill(c.waiting)
                .child(lbl(&live_count.to_string(), BADGE, c.on_action)),
        );
    }
    heading = heading.child(el().grow(1.)).child(
        row()
            .key("decisions-refresh")
            .min_h(hit_h)
            .px(10.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(c.card)
            .border_gradient(1., c.edge_top, c.edge)
            .hover_fill(c.hover)
            .role("button")
            .label(if state.is_refreshing() {
                "Checking decisions"
            } else {
                "Refresh decisions"
            })
            .focusable(true)
            .disabled(state.is_refreshing())
            .child(lbl(
                if state.is_refreshing() {
                    "Checking…"
                } else {
                    "Refresh"
                },
                META,
                c.secondary,
            ))
            .on_press(move |s: &mut S| access(s).refresh()),
    );
    section = section.child(heading);

    // Ephemeral confirmation/warning notices
    for (idx, notice) in state.notices.iter().enumerate() {
        let (bg, fg) = match notice.kind {
            NoticeKind::Success => (c.working_bg, c.working),
            NoticeKind::Warning => (c.waiting_bg, c.waiting),
        };
        section = section.child(
            row()
                .key(format!("decision-notice/{idx}"))
                .w_full()
                .px(12.)
                .py(8.)
                .gap(8.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(bg)
                .border(1., fg.alpha(0.28))
                .child(lbl(&notice.message, META, fg).grow(1.).shrink().min_w(0.).wrap())
                .child(
                    row()
                        .min_h(if narrow { 36. } else { 24. })
                        .px(8.)
                        .items_center()
                        .radius(6.)
                        .hover_fill(c.hover)
                        .role("button")
                        .label("Dismiss notice")
                        .focusable(true)
                        .child(lbl("Dismiss", BADGE, fg))
                        .on_press(move |s: &mut S| access(s).dismiss_notice(idx)),
                ),
        );
    }

    // Fetch errors (honest, never hiding the other endpoint)
    for (source, err) in [
        ("Worker questions", state.pending_input_error.as_deref()),
        ("Primary decisions", state.coordinator_error.as_deref()),
    ] {
        if let Some(err) = err {
            section = section.child(
                row()
                    .w_full()
                    .px(12.)
                    .py(8.)
                    .gap(8.)
                    .items_center()
                    .radius(8.)
                    .continuous_corners()
                    .fill(c.waiting_bg)
                    .border(1., c.waiting.alpha(0.3))
                    .child(
                        lbl(&format!("{source}: {err}"), META, c.waiting)
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .wrap(),
                    ),
            );
        }
    }

    // Live / unverified / responding decision cards
    for card in &state.items {
        section = section.child(render_decision_card(
            state,
            card,
            &c,
            narrow,
            access,
            on_open_thread.clone(),
        ));
    }

    // Honest non-urgent notices for stale/phantom attention reported by /api/act-as
    for (idx, notice) in stale.iter().enumerate() {
        let mut meta_parts = vec![notice.project_name.clone()];
        if let Some(worker) = &notice.worker_title {
            meta_parts.push(worker.clone());
        }
        if let Some(tid) = &notice.thread_id {
            meta_parts.push(format!("thread {}", short_id(tid)));
        }
        if let Some(rid) = &notice.run_id {
            meta_parts.push(format!("run {}", short_id(rid)));
        }
        let mut row_el = col()
            .key(format!("stale-attention/{idx}"))
            .w_full()
            .px(12.)
            .py(10.)
            .gap(6.)
            .radius(10.)
            .continuous_corners()
            .fill(c.card)
            .border_gradient(1., c.edge_top, c.edge)
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(
                        row()
                            .h(18.)
                            .px(6.)
                            .items_center()
                            .radius(5.)
                            .continuous_corners()
                            .fill(c.pill)
                            .child(lbl("Unverified attention", BADGE, c.secondary)),
                    )
                    .child(
                        lbl(&meta_parts.join(" · "), META, c.secondary)
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .max_lines(1),
                    ),
            )
            .child(lbl(&notice.reason, META, c.muted).w_full().wrap());

        let mut actions = row().w_full().gap(8.).items_center().child(el().grow(1.));
        if let (Some(open), Some(tid)) = (&on_open_thread, &notice.thread_id) {
            let target = DecisionTarget {
                environment_id: None,
                thread_id: Some(tid.clone()),
                run_id: notice.run_id.clone(),
                request_id: String::new(),
                project_id: Some(notice.project_id.clone()),
                project_title: Some(notice.project_name.clone()),
            };
            let open_cb = open.clone();
            actions = actions.child(
                row()
                    .min_h(hit_h)
                    .px(10.)
                    .items_center()
                    .radius(8.)
                    .continuous_corners()
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .role("button")
                    .label("Inspect thread")
                    .focusable(true)
                    .child(lbl("Inspect thread", META, c.text))
                    .on_press(move |s: &mut S| open_cb(s, &target)),
            );
        }
        actions = actions.child(
            row()
                .min_h(hit_h)
                .px(10.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.pill)
                .hover_fill(c.hover)
                .role("button")
                .label("Check status")
                .focusable(true)
                .child(lbl("Check status", META, c.text))
                .on_press(move |s: &mut S| access(s).refresh()),
        );
        row_el = row_el.child(actions);
        section = section.child(row_el);
    }

    Some(section)
}

/// Renders a compact inset response drawer pinned above the composer in Tot chat,
/// project chat, or a worker thread.
///
/// Shares the exact same `DecisionState` as `decision_section` (In flight), so submitting
/// or approving here immediately clears the decision in both views.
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
    let matching = state.items_for_scope(&scope);
    if matching.is_empty() && state.notices.is_empty() {
        return None;
    }

    let c = Palette::new(dark);
    let hit_h = if narrow { 44. } else { 28. };
    let mut drawer = col()
        .key("decision-drawer")
        .w(width)
        .pb(6.)
        .gap(6.);

    // Brief dismissible confirmation/warning banner when a decision was just answered.
    if let Some((idx, notice)) = state.notices.iter().enumerate().last() {
        let (bg, fg) = match notice.kind {
            NoticeKind::Success => (c.working_bg, c.working),
            NoticeKind::Warning => (c.waiting_bg, c.waiting),
        };
        drawer = drawer.child(
            row()
                .key(format!("drawer-notice/{idx}"))
                .w_full()
                .px(12.)
                .py(7.)
                .gap(8.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(bg)
                .border(1., fg.alpha(0.28))
                .child(lbl(&notice.message, META, fg).grow(1.).shrink().min_w(0.).wrap())
                .child(
                    row()
                        .min_h(if narrow { 36. } else { 24. })
                        .px(8.)
                        .items_center()
                        .radius(6.)
                        .hover_fill(c.hover)
                        .role("button")
                        .label("Dismiss notice")
                        .focusable(true)
                        .child(lbl("Dismiss", BADGE, fg))
                        .on_press(move |s: &mut S| access(s).dismiss_notice(idx)),
                ),
        );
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
        let mut bar = row()
            .key(format!("drawer-bar/{}", current.id.stable_key()))
            .w_full()
            .min_h(if narrow { 44. } else { 38. })
            .px(12.)
            .py(6.)
            .gap(8.)
            .items_center()
            .radius(12.)
            .continuous_corners()
            .fill(c.card)
            .border_gradient(
                1.,
                if current.availability.is_live_pending() {
                    c.waiting.alpha(0.4)
                } else {
                    c.edge_top
                },
                c.edge,
            )
            .shadow(1., 3., c.shadow)
            .hover_fill(c.hover)
            .role("button")
            .label(format!("Expand {}", current.badge_label()))
            .focusable(true)
            .on_press(move |s: &mut S| access(s).set_drawer_collapsed(false))
            .child(
                row()
                    .h(20.)
                    .px(7.)
                    .items_center()
                    .radius(6.)
                    .continuous_corners()
                    .fill(if current.availability.is_live_pending() {
                        c.waiting
                    } else {
                        c.pill
                    })
                    .child(lbl(
                        current.badge_label(),
                        BADGE,
                        if current.availability.is_live_pending() {
                            c.on_action
                        } else {
                            c.secondary
                        },
                    )),
            )
            .child(
                lbl(&current.title, LABEL, c.text)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
            );
        if total > 1 {
            bar = bar.child(lbl(&format!("{}/{}", pos + 1, total), META, c.muted));
        }
        bar = bar.child(lbl("Expand", META, c.action));
        return Some(drawer.child(bar));
    }

    // Expanded compact drawer header bar (paging + collapse) above the card
    let mut chrome = row()
        .w_full()
        .px(2.)
        .gap(6.)
        .items_center()
        .child(lbl(
            if total == 1 {
                "Pending decision"
            } else {
                "Pending decisions"
            },
            SECTION,
            c.muted,
        ));
    if total > 1 {
        let prev_scope = scope.clone();
        let next_scope = scope;
        chrome = chrome
            .child(
                row()
                    .key("drawer-prev")
                    .min_h(hit_h)
                    .px(8.)
                    .items_center()
                    .radius(6.)
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .role("button")
                    .label("Previous decision")
                    .focusable(true)
                    .child(lbl("Prev", BADGE, c.secondary))
                    .on_press(move |s: &mut S| access(s).select_drawer_relative(&prev_scope, -1)),
            )
            .child(lbl(&format!("{}/{}", pos + 1, total), META, c.muted))
            .child(
                row()
                    .key("drawer-next")
                    .min_h(hit_h)
                    .px(8.)
                    .items_center()
                    .radius(6.)
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .role("button")
                    .label("Next decision")
                    .focusable(true)
                    .child(lbl("Next", BADGE, c.secondary))
                    .on_press(move |s: &mut S| access(s).select_drawer_relative(&next_scope, 1)),
            );
    }
    chrome = chrome.child(el().grow(1.)).child(
        row()
            .key("drawer-collapse")
            .min_h(hit_h)
            .px(8.)
            .items_center()
            .radius(6.)
            .fill(c.pill)
            .hover_fill(c.hover)
            .role("button")
            .label("Collapse decision drawer")
            .focusable(true)
            .child(lbl("Hide", BADGE, c.secondary))
            .on_press(move |s: &mut S| access(s).set_drawer_collapsed(true)),
    );

    drawer = drawer.child(chrome).child(render_decision_card(
        state,
        current,
        &c,
        narrow,
        access,
        on_open_thread,
    ));
    Some(drawer)
}

fn render_decision_card<S, A, O>(
    state: &DecisionState,
    card: &DecisionCard,
    c: &Palette,
    narrow: bool,
    access: A,
    on_open_thread: Option<O>,
) -> El
where
    S: 'static,
    A: Fn(&mut S) -> &mut DecisionState + Copy + 'static,
    O: Fn(&mut S, &DecisionTarget) + Clone + 'static,
{
    let hit_h = if narrow { 44. } else { 32. };
    let actionable = card.availability.is_actionable();
    let live_pending = card.availability.is_live_pending();

    let (pill_bg, pill_fg, pill_text) = match &card.availability {
        DecisionAvailability::Actionable | DecisionAvailability::MissingScope => {
            (c.waiting, c.on_action, card.badge_label())
        }
        DecisionAvailability::Responding => (c.pill, c.secondary, "Sending…"),
        DecisionAvailability::Unverified(_) => (c.pill, c.secondary, "Checking status"),
        DecisionAvailability::Uncertain(_) => (c.waiting_bg, c.waiting, "Needs verification"),
        DecisionAvailability::NotActionable(_) => (c.pill, c.muted, "Unavailable"),
    };

    let mut header = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(
            row()
                .h(20.)
                .px(7.)
                .items_center()
                .radius(6.)
                .continuous_corners()
                .fill(pill_bg)
                .child(lbl(pill_text, BADGE, pill_fg)),
        );
    if let Some(project) = &card.target.project_title {
        header = header.child(
            lbl(project, META, c.secondary)
                .shrink()
                .min_w(0.)
                .max_lines(1),
        );
    }
    if !card.blocking {
        header = header.child(lbl("Non-blocking", BADGE, c.muted));
    }
    header = header.child(el().grow(1.));

    // Compact exact identity line (env / thread / run / request)
    let mut id_parts = Vec::new();
    if let Some(env) = &card.target.environment_id {
        id_parts.push(format!("env {}", short_id(env)));
    }
    if let Some(tid) = &card.target.thread_id {
        id_parts.push(format!("thread {}", short_id(tid)));
    }
    if let Some(rid) = &card.target.run_id {
        id_parts.push(format!("run {}", short_id(rid)));
    }
    if !card.target.request_id.is_empty() {
        id_parts.push(format!("req {}", short_id(&card.target.request_id)));
    }

    let mut body = col()
        .key(format!("decision/{}", card.id.stable_key()))
        .w_full()
        .padding(14.)
        .gap(10.)
        .radius(12.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(
            1.,
            if live_pending {
                c.waiting.alpha(0.35)
            } else {
                c.edge_top
            },
            c.edge,
        )
        .shadow(1., 3., c.shadow)
        .child(header)
        .child(lbl(&card.title, TITLE, c.text).w_full().wrap());

    if !id_parts.is_empty() {
        body = body.child(lbl(&id_parts.join(" · "), CODE_META, c.muted).w_full().wrap());
    }

    if let Some(summary) = &card.summary
        && summary != &card.title
    {
        body = body.child(lbl(summary, BODY, c.prose).w_full().wrap().selectable(true));
    }

    if card.schema_changed {
        body = body.child(
            row()
                .w_full()
                .px(10.)
                .py(6.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.25))
                .child(
                    lbl(
                        "These questions changed on the host. Review them before sending.",
                        META,
                        c.waiting,
                    )
                    .w_full()
                    .wrap(),
                ),
        );
    }

    if card.kind == DecisionKind::Question {
        for question in &card.questions {
            body = body.child(render_question(
                state,
                &card.id,
                question,
                actionable,
                c,
                narrow,
                access,
            ));
        }
    }

    // Status / scope / error banners
    let status_note = match &card.availability {
        DecisionAvailability::MissingScope => {
            Some(("This connection lacks approvals:answer permission (read-only).".to_owned(), c.muted))
        }
        DecisionAvailability::Unverified(msg)
        | DecisionAvailability::NotActionable(msg) => Some((msg.clone(), c.secondary)),
        DecisionAvailability::Uncertain(msg) => Some((msg.clone(), c.waiting)),
        DecisionAvailability::Responding => {
            Some(("Sending response to host…".to_owned(), c.secondary))
        }
        DecisionAvailability::Actionable => card
            .host_error
            .as_ref()
            .map(|e| (e.clone(), c.waiting)),
    };
    if let Some((note, color)) = status_note {
        body = body.child(lbl(&note, META, color).w_full().wrap());
    }

    if let Some(err) = state.error_for(&card.id)
        && !matches!(&card.availability, DecisionAvailability::Uncertain(_))
    {
        body = body.child(
            row()
                .w_full()
                .px(10.)
                .py(7.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.3))
                .child(lbl(&err.message, META, c.waiting).w_full().wrap()),
        );
    }

    // Action bar
    let mut actions = row().w_full().gap(8.).items_center();
    if let Some(open) = on_open_thread
        && card.target.thread_id.is_some()
        && card.target.project_id.is_some()
    {
        let target = card.target.clone();
        actions = actions.child(
            row()
                .key(format!("decision-open/{}", card.id.stable_key()))
                .min_h(hit_h)
                .px(10.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.pill)
                .hover_fill(c.hover)
                .role("button")
                .label("Open thread")
                .focusable(true)
                .child(lbl("Open thread", META, c.text))
                .on_press(move |s: &mut S| open(s, &target)),
        );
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
        actions = actions.child(
            row()
                .key(format!("decision-check/{}", card.id.stable_key()))
                .min_h(hit_h)
                .px(12.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.pill)
                .hover_fill(c.hover)
                .role("button")
                .label("Check status")
                .focusable(true)
                .disabled(state.is_refreshing())
                .child(lbl("Check status", LABEL, c.text))
                .on_press(move |s: &mut S| access(s).retry_or_check(&id)),
        );
    } else if card.kind == DecisionKind::Approval {
        for choice in [
            ApprovalChoice::Cancel,
            ApprovalChoice::Decline,
            ApprovalChoice::AcceptOnce,
        ] {
            let primary = choice == ApprovalChoice::AcceptOnce;
            let id = card.id.clone();
            let mut btn = row()
                .key(format!(
                    "decision-approve/{}/{}",
                    card.id.stable_key(),
                    choice.wire_value()
                ))
                .min_h(hit_h)
                .px(12.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .role("button")
                .label(choice.label())
                .focusable(true)
                .disabled(!actionable)
                .on_press(move |s: &mut S| access(s).submit_approval(&id, choice));
            if primary && actionable {
                btn = btn
                    .fill(c.action)
                    .gradient(c.action_top, c.action)
                    .child(lbl(choice.label(), LABEL, c.on_action));
            } else {
                btn = btn
                    .fill(c.pill)
                    .hover_fill(c.hover)
                    .child(lbl(
                        choice.label(),
                        LABEL,
                        if actionable { c.text } else { c.muted },
                    ));
            }
            actions = actions.child(btn);
        }
    } else {
        let ready = state.can_submit_question(&card.id);
        let id = card.id.clone();
        let button_text = if state.is_submitting(&card.id) {
            "Sending…"
        } else if has_retryable_err {
            "Retry"
        } else {
            "Submit answer"
        };
        let mut submit = row()
            .key(format!("decision-submit/{}", card.id.stable_key()))
            .min_h(hit_h)
            .px(14.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .role("button")
            .label(button_text)
            .focusable(true)
            .disabled(!ready)
            .on_press(move |s: &mut S| access(s).submit_question(&id));
        if ready {
            submit = submit
                .fill(c.action)
                .gradient(c.action_top, c.action)
                .child(lbl(button_text, LABEL, c.on_action));
        } else {
            submit = submit
                .fill(c.pill)
                .child(lbl(button_text, LABEL, c.muted));
        }
        actions = actions.child(submit);
    }

    body.child(actions)
}

fn render_question<S, A>(
    state: &DecisionState,
    decision_id: &DecisionId,
    question: &DecisionQuestion,
    enabled: bool,
    c: &Palette,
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
        .gap(8.);

    if let Some(header) = question.header.as_deref().filter(|h| !h.trim().is_empty()) {
        block = block.child(lbl(header, SECTION, c.muted));
    }
    block = block.child(lbl(&question.question, BODY, c.text).w_full().wrap().selectable(true));

    if !question.options.is_empty() {
        let mut opts = well(col(), c, 10.).w_full().padding(4.).gap(3.);
        for (idx, option) in question.options.iter().enumerate() {
            let value = option.answer_value().to_owned();
            let selected = state.is_option_selected(decision_id, &question.id, &value);
            let multi = question.is_multi_select();
            let id = decision_id.clone();
            let qid = question.id.clone();
            let val_for_click = value.clone();

            let indicator = el()
                .size(14., 14.)
                .radius(if multi { 4. } else { 7. })
                .border(1.5, if selected { c.action } else { c.muted })
                .center()
                .child(el().size(6., 6.).radius(if multi { 2. } else { 3. }).fill(
                    if selected {
                        c.action
                    } else {
                        c.well.alpha(0.0)
                    },
                ));

            let mut copy = col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(2.)
                .child(lbl(&option.label, LABEL, c.text).w_full().wrap());
            if let Some(desc) = option
                .description
                .as_deref()
                .filter(|d| !d.trim().is_empty() && *d != option.label)
            {
                copy = copy.child(lbl(desc, META, c.secondary).w_full().wrap());
            }

            let mut opt_row = row()
                .key(format!("opt/{}/{}/{}", decision_id.stable_key(), question.id, idx))
                .w_full()
                .min_h(if narrow { 44. } else { 36. })
                .px(10.)
                .py(7.)
                .gap(10.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .hover_fill(if selected { c.active } else { c.well_hover })
                .role("button")
                .label(option.label.clone())
                .focusable(true)
                .disabled(!enabled)
                .child(indicator)
                .child(copy)
                .on_press(move |s: &mut S| {
                    access(s).toggle_option(&id, &qid, &val_for_click, multi);
                });
            if selected {
                opt_row = selected_fill(opt_row, c);
            }
            opts = opts.child(opt_row);
        }
        block = block.child(opts);
    }

    if question.allows_custom() {
        let edit = state.custom_input(decision_id, &question.id);
        let id = decision_id.clone();
        let qid = question.id.clone();
        let placeholder = if question.options.is_empty() {
            "Type your answer…"
        } else {
            "Or type your own answer…"
        };
        let input_box = row()
            .w_full()
            .min_h(if narrow { 44. } else { 38. })
            .px(12.)
            .items_center()
            .radius(10.)
            .continuous_corners()
            .fill(c.composer)
            .border_gradient(1., c.edge_top, c.edge)
            .child(
                text_input(edit, BODY)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .h(36.)
                    .py(7.)
                    .key(format!("input/{}/{}", decision_id.stable_key(), question.id))
                    .label(format!("Answer to {}", question.question))
                    .color(c.text)
                    .placeholder(placeholder, c.muted)
                    .disabled(!enabled)
                    .on_edit(move |s: &mut S| access(s).custom_input_mut(&id, &qid)),
            );
        block = block.child(input_box);
    }

    block
}

fn short_id(id: &str) -> String {
    let trimmed = id.trim();
    if trimmed.chars().count() <= 12 {
        trimmed.to_owned()
    } else {
        let head: String = trimmed.chars().take(8).collect();
        format!("{head}…")
    }
}

#[cfg(test)]
#[path = "decisions_tests.rs"]
mod tests;
