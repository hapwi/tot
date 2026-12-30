use super::*;
use serde_json::{Value, json};

#[derive(Default)]
pub(crate) struct DraftReview {
    repository: String,
    head: String,
    base: String,
    request_id: String,
    pub notes: Vec<LineNote>,
    pub selected: usize,
    pub expanded: bool,
    pub confirming: bool,
}

pub(crate) struct LineNote {
    pub path: String,
    pub side: &'static str,
    pub line: usize,
    pub text: TextEdit,
}

impl DraftReview {
    pub fn matches(&self, detail: &PullRequestDetail) -> bool {
        self.notes.is_empty()
            || (self.head == detail.head_sha
                && self.base == detail.base_sha
                && self.repository == detail.repository)
    }

    fn changed(&mut self) {
        self.request_id.clear();
        self.confirming = false;
    }

    pub fn remove(&mut self) {
        if self.selected < self.notes.len() {
            self.notes.remove(self.selected);
            self.selected = self.selected.min(self.notes.len().saturating_sub(1));
            self.changed();
        }
    }

    pub fn can_post(&self) -> bool {
        !self.notes.is_empty()
            && self.notes.len() <= 50
            && self.notes.iter().all(|note| {
                !note.text.text.trim().is_empty() && note.text.text.encode_utf16().count() <= 16384
            })
    }
}

impl PullRequestState {
    pub(crate) fn reviewable(&self) -> bool {
        self.busy.is_none()
            && self.error.is_none()
            && self.detail.as_ref().is_some_and(|pr| {
                (self.source || pr.can_write)
                    && matches!(pr.summary.status.as_str(), "open" | "draft")
                    && !pr.head_sha.is_empty()
                    && !pr.base_sha.is_empty()
                    && !pr.repository.is_empty()
                    && self.review.matches(pr)
            })
    }

    pub(super) fn review_body(&mut self, project: String) -> Option<Value> {
        if !self.reviewable() || !self.review.can_post() || !self.review.confirming {
            return None;
        }
        let forge = self.forge();
        let draft = &mut self.review;
        if draft.request_id.is_empty() {
            draft.request_id = uuid::Uuid::new_v4().to_string();
        }
        let comments: Vec<_> = draft
            .notes
            .iter()
            .map(|n| {
                json!({
                    "path":n.path, "side":n.side, "line":n.line, "body":n.text.text
                })
            })
            .collect();
        Some(
            json!({"action":"inline-review","projectId":project,"number":self.number,
            "forge":forge,"repository":draft.repository,"headSha":draft.head,"baseSha":draft.base,
            "clientRequestId":draft.request_id, "comments":comments}),
        )
    }
}

impl WorkAreaState {
    pub(crate) fn review_mut(&mut self, id: u64) -> &mut DraftReview {
        &mut self
            .extra_mut(id)
            .and_then(|e| e.pull.as_mut())
            .expect("open review")
            .review
    }

    pub(crate) fn add_review_note(&mut self, id: u64, side: &'static str, line: usize) {
        let Some(pull) = self.extra_mut(id).and_then(|e| e.pull.as_mut()) else {
            return;
        };
        if !pull.reviewable() || pull.current_patches().is_none() {
            return;
        }
        let (Some(path), Some(pr)) = (&pull.file, &pull.detail) else {
            return;
        };
        let draft = &mut pull.review;
        if draft.notes.is_empty() {
            draft.head = pr.head_sha.clone();
            draft.base = pr.base_sha.clone();
            draft.repository = pr.repository.clone();
        }
        if let Some(index) = draft
            .notes
            .iter()
            .position(|n| &n.path == path && n.line == line && n.side == side)
        {
            draft.selected = index;
        } else if draft.notes.len() < 50 {
            draft.changed();
            draft.selected = draft.notes.len();
            draft.notes.push(LineNote {
                path: path.clone(),
                side,
                line,
                text: TextEdit::default(),
            });
        } else {
            pull.action_error = Some("Post or remove a comment before adding more than 50.".into());
        }
        draft.expanded = true;
        draft.confirming = false;
    }

    pub(crate) fn change_review_note(&mut self, id: u64) {
        self.review_mut(id).changed();
    }

    pub(crate) fn submit_review(&mut self, id: u64) {
        let Some(project) = self.project_id(id) else {
            return;
        };
        let Some(pull) = self.extra_mut(id).and_then(|e| e.pull.as_mut()) else {
            return;
        };
        let Some(body) = pull.review_body(project) else {
            return;
        };
        pull.review.confirming = false;
        self.send_pull_action(id, "inline-review", body);
    }
}
