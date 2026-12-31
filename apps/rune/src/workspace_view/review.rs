//! The review queue: every open pull request on Tot's projects waiting for the user's decision,
//! grouped by project. Opening one shows its proof (screenshots and recordings the agents
//! attached), what it was for, its checks and description, with Approve, Request changes and
//! Ask for proof. Approving merges it, or arms auto-merge while checks run; requesting changes
//! sends the feedback to the project's bot, and the pull request returns here when it moves.

use super::*;
use rune::{FileDialogOptions, Image, ImageCache, Latest, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

const REFRESH_OPEN: Duration = Duration::from_secs(60);
// Native links signal changes immediately. Discover other recent activity once a minute.
const REFRESH_ACTIVITY: Duration = Duration::from_secs(60);
const REFRESH_CLOSED: Duration = Duration::from_secs(300);
const CHAT_PR_FRESHNESS: Duration = Duration::from_secs(330);
const BODY_LINES: usize = 14;
/// Room for about ten full screenshots, so stepping back to a recent pull request is instant.
const PROOF_IMAGE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PrRef {
    project_id: String,
    #[serde(default)]
    host: String,
    repository: String,
    number: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Counts {
    #[serde(default)]
    passed: u32,
    #[serde(default)]
    failed: u32,
    #[serde(default)]
    pending: u32,
    #[serde(default)]
    total: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Blocker {
    kind: String,
    text: String,
    #[serde(default)]
    blocking: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Decision {
    state: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    feedback: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Named {
    id: String,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Item {
    key: String,
    #[serde(rename = "ref")]
    pr: PrRef,
    project: Named,
    title: String,
    url: String,
    #[serde(default)]
    author: Option<String>,
    state: String,
    #[serde(default)]
    is_draft: bool,
    #[serde(default)]
    head_sha: Option<String>,
    #[serde(default)]
    head_branch: String,
    #[serde(default)]
    base_branch: String,
    #[serde(default)]
    additions: u32,
    #[serde(default)]
    deletions: u32,
    #[serde(default)]
    changed_files: u32,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    checks: Counts,
    #[serde(default)]
    mergeability: String,
    #[serde(default)]
    blockers: Vec<Blocker>,
    status: String,
    #[serde(default)]
    decision: Option<Decision>,
    #[serde(default)]
    task: Option<Named>,
    #[serde(default)]
    by_tot: bool,
    #[serde(default)]
    proof_count: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub(crate) struct Problem {
    title: String,
    message: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PullEvent {
    key: String,
    #[serde(rename = "ref")]
    pr: PrRef,
    project_title: String,
    #[serde(default)]
    thread_ids: Vec<String>,
    pub(super) url: String,
    title: String,
    created_at: String,
    activity_at: Option<String>,
    #[serde(default)]
    checks_failing: bool,
    pub(super) state: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Queue {
    #[serde(default, rename = "sourceDetail")]
    source_detail: bool,
    #[serde(default, rename = "pullEvents")]
    pull_events: Vec<PullEvent>,
    #[serde(default)]
    items: Vec<Item>,
    #[serde(default)]
    waiting: usize,
    #[serde(default)]
    errors: Vec<Problem>,
    #[serde(default, rename = "chatPullRequests")]
    chat_pull_requests: Vec<pull_request_links::Observation>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckRow {
    name: String,
    status: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    url: Option<String>,
}

impl CheckRow {
    fn rank(&self) -> u8 {
        match self.status.as_str() {
            "failure" | "cancelled" | "action-required" => 0,
            "pending" => 1,
            _ => 2,
        }
    }
}

// Keep the forge's order within each group. Do this on receipt, once per read.
fn ordered_checks<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<CheckRow>, D::Error> {
    let mut checks = Vec::<CheckRow>::deserialize(input)?;
    checks.sort_by_key(CheckRow::rank);
    Ok(checks)
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Proof {
    id: String,
    name: String,
    #[serde(default)]
    mime_type: String,
    #[serde(default)]
    size_bytes: u64,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    recorded_at: String,
}

impl Proof {
    fn is_image(&self) -> bool { self.kind == "image" || self.mime_type.starts_with("image/") }
    fn is_video(&self) -> bool { self.mime_type.starts_with("video/") }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detail {
    #[serde(flatten)]
    item: Item,
    #[serde(default)]
    body: String,
    #[serde(default, deserialize_with = "ordered_checks")]
    all_checks: Vec<CheckRow>,
    #[serde(default)]
    proof: Vec<Proof>,
    #[serde(default = "yes")]
    can_merge: bool,
}
fn yes() -> bool { true }

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Filter {
    #[default]
    ToReview,
    SentBack,
    Merging,
    Done,
}

impl Filter {
    const ALL: [Filter; 4] = [Filter::ToReview, Filter::SentBack, Filter::Merging, Filter::Done];
    fn name(self) -> &'static str {
        match self {
            Filter::ToReview => "To review",
            Filter::SentBack => "Sent back",
            Filter::Merging => "Merging",
            Filter::Done => "Done",
        }
    }
    fn key(self) -> &'static str {
        match self {
            Filter::ToReview => "review-filter/review",
            Filter::SentBack => "review-filter/sent-back",
            Filter::Merging => "review-filter/merging",
            Filter::Done => "review-filter/done",
        }
    }
    fn matches(self, status: &str) -> bool {
        match self {
            Filter::ToReview => matches!(status, "needs-review" | "updated"),
            Filter::SentBack => status == "changes-requested",
            Filter::Merging => status == "merging",
            Filter::Done => matches!(status, "merged" | "closed"),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Reject,
    Proof,
}

struct Compose {
    mode: Mode,
    text: TextEdit,
    comment: bool,
}

enum Done {
    Reopened(String, bool),
    Approved(String, String),
    Sent(String, String),
}

#[derive(Default)]
pub(crate) struct Panel {
    pub(crate) startup_events: Vec<PullEvent>,
    queue: Option<Queue>,
    pending_by_project: HashMap<String, PendingReviews>,
    spinner_slots: HashMap<String, SpinnerSlot>,
    loaded_at: Option<Instant>,
    chat_pr_at: Option<Instant>,
    list_error: Option<String>,
    list_job: Latest<Result<Queue, String>>,
    activity_at: Option<Instant>,
    activity_job: Latest<Result<Vec<PullEvent>, String>>,
    pub(crate) filter: Filter,
    pub(crate) selected: Option<String>,
    detail: Option<Detail>,
    detail_target: Option<PrRef>,
    detail_error: Option<String>,
    detail_job: Latest<Result<Detail, String>>,
    compose: Option<Compose>,
    confirm_override: bool,
    action_job: Latest<Result<Done, String>>,
    notice: Option<(bool, String)>,
    /// Decoded proof images, least recently shown pull request first.
    images: Vec<(String, Result<Image, String>)>,
    /// A pull request's proof was on screen at the last poll.
    proof_shown: bool,
    image_job: Latest<(String, Result<Image, String>)>,
    /// A proof image shown large.
    viewer: Option<String>,
    save_job: Latest<Result<String, String>>,
    body_open: bool,
    checks_open: bool,
}

struct PendingReviews {
    first: usize,
    count: usize,
}

// Host updates land without layout animation. Drive just the badge's trailing space
// from the activity clock so background changes don't animate the whole sidebar.
struct SpinnerSlot {
    working: bool,
    progress: f32,
    last: f64,
}

pub(crate) fn tick_badges(s: &mut State, now: f64) -> bool {
    let animate = s.activity.motion_allowed(s.surfaces.motion_enabled());
    let mut moving = false;
    let panel = &mut s.review;
    if panel.pending_by_project.is_empty() {
        panel.spinner_slots.clear();
        return false;
    }
    for project in &s.catalog.project_bots {
        let Some(id) = project.project_id.as_ref() else { continue };
        if project.pinned || !panel.pending_by_project.contains_key(id) { continue; }
        let working = activity::channel_sidebar_status(project, &s.decisions) == Some("Working");
        let target = if working { 1. } else { 0. };
        let Some(slot) = panel.spinner_slots.get_mut(id) else {
            panel.spinner_slots.insert(id.clone(), SpinnerSlot { working, progress: target, last: now });
            continue;
        };
        if slot.working != working {
            slot.working = working;
            slot.last = now;
        }
        if slot.progress != target {
            let step = ((now - slot.last).max(0.) / 0.24) as f32;
            slot.progress = if !animate { target } else if working {
                (slot.progress + step).min(1.)
            } else {
                (slot.progress - step).max(0.)
            };
            moving = true;
        }
        slot.last = now;
    }
    panel.spinner_slots.retain(|_, slot| slot.last == now);
    moving
}

impl Panel {
    pub(super) fn spinner_space(&self, id: &str, working: bool) -> f32 {
        let Some(slot) = self.spinner_slots.get(id) else { return if working { 1. } else { 0. } };
        let t = slot.progress;
        t * t * (3. - 2. * t)
    }

    // Keep per-frame project lookups independent of the number of reviews.
    // Only the list and detail replies can change a row’s review status.
    fn index_pending(&mut self) {
        self.pending_by_project.clear();
        let Some(queue) = &self.queue else { return };
        for (index, item) in queue.items.iter().enumerate() {
            if Filter::ToReview.matches(&item.status) {
                self.pending_by_project.entry(item.pr.project_id.clone())
                    .or_insert(PendingReviews { first: index, count: 0 }).count += 1;
            }
        }
    }

    fn pending_project(&self, project: &str) -> Option<(&Item, usize)> {
        let pending = self.pending_by_project.get(project)?;
        Some((self.queue.as_ref()?.items.get(pending.first)?, pending.count))
    }

    pub(super) fn project_summary(&self, project: &str) -> Option<(usize, String)> {
        let (first, count) = self.pending_project(project)?;
        let hint = if count == 1 {
            format!("Pull request #{} awaiting review — {}", first.pr.number, first.title)
        } else {
            format!("{count} pull requests awaiting review")
        };
        Some((count, hint))
    }

    pub(crate) fn waiting(&self) -> usize { self.queue.as_ref().map_or(0, |q| q.waiting) }

    pub(super) fn source_detail(&self) -> bool {
        self.queue.as_ref().is_some_and(|queue| queue.source_detail)
    }

    pub(super) fn chat_pr_snapshot(&self) -> Option<(Instant, &[pull_request_links::Observation])> {
        let at = self.chat_pr_at.filter(|at| at.elapsed() < CHAT_PR_FRESHNESS)?;
        let rows = &self.queue.as_ref()?.chat_pull_requests;
        (!rows.is_empty()).then_some((at, rows.as_slice()))
    }

    // A list refresh may finish while the user reads a different revision.
    // Never move a pending decision to that revision behind their back.
    fn detail_update(&self) -> Option<&str> {
        if let Some(error) = &self.detail_error { return Some(error); }
        let shown = &self.detail.as_ref()?.item;
        let latest = self.queue.as_ref()?.items.iter().find(|i| i.key == shown.key && i.pr == shown.pr)?;
        if latest.head_sha.is_some() && latest.head_sha != shown.head_sha {
            Some("New commits are available.")
        } else if latest.status != shown.status || latest.state != shown.state || latest.is_draft != shown.is_draft {
            Some("The pull request status changed.")
        } else if latest.checks != shown.checks
            && (latest.pr.host != "source.tanstack.com" || latest.checks.total != 0) {
            // Source only returns checks on an individual read. An empty
            // summary cannot mark a live result stale or clear a failure.
            Some("Check results changed.")
        } else {
            None
        }
    }

    /// Steps back one layer: the image, the feedback box, then (narrow) the selection.
    pub(crate) fn back(&mut self, narrow: bool) -> bool {
        if self.viewer.take().is_some() { return true; }
        if self.compose.take().is_some() { return true; }
        if self.confirm_override { self.confirm_override = false; return true; }
        if narrow && self.selected.is_some() { self.deselect(); return true; }
        false
    }

    fn deselect(&mut self) {
        self.selected = None;
        self.detail_job.cancel();
        self.detail_target = None;
        self.detail = None;
        self.detail_error = None;
        self.compose = None;
        self.confirm_override = false;
        self.viewer = None;
        self.body_open = false;
        self.checks_open = false;
    }

    fn image(&self, id: &str) -> Option<&Result<Image, String>> {
        self.images.iter().find(|(key, _)| key == id).map(|(_, image)| image)
    }

    /// Images on screen always stay, whatever their size, so they never load twice in a row.
    /// The rest share what is left of `budget`. Their failures go, so reopening tries again.
    fn trim_images(&mut self, budget: usize) {
        let Panel { images, detail, viewer, proof_shown, .. } = self;
        let shown: HashSet<&str> = detail.iter().filter(|_| *proof_shown).flat_map(|d| &d.proof).map(|p| &p.id)
            .chain(viewer.iter().filter(|_| *proof_shown)).map(String::as_str).collect();
        images.retain(|(id, image)| image.is_ok() || shown.contains(id.as_str()));
        images.sort_by_key(|(id, _)| shown.contains(id.as_str()));
        let size = |image: &Result<Image, String>| image.as_ref().map_or(0, Image::decoded_bytes);
        let mut total: usize = images.iter().map(|(_, image)| size(image)).sum();
        images.retain(|(id, image)| {
            if total <= budget || shown.contains(id.as_str()) { return true; }
            total -= size(image);
            false
        });
    }

    #[cfg(test)]
    pub(crate) fn load_for_test(&mut self, queue: Value, detail: Option<Value>) {
        self.queue = Some(serde_json::from_value(queue).unwrap());
        self.index_pending();
        let at = Instant::now();
        self.loaded_at = Some(at);
        self.chat_pr_at = Some(at);
        if let Some(detail) = detail {
            let detail: Detail = serde_json::from_value(detail).unwrap();
            self.selected = Some(detail.item.key.clone());
            self.detail = Some(detail);
        }
    }

    #[cfg(test)]
    pub(super) fn age_chat_prs_for_test(&mut self) {
        self.chat_pr_at = Some(Instant::now() - CHAT_PR_FRESHNESS);
    }
}

fn client(s: &State) -> crate::desktop_surfaces::DesktopClient { s.surfaces.client.clone() }

fn refresh(s: &mut State) {
    request_list(s, true);
    if s.review.detail.as_ref().is_some_and(|d| d.item.pr.host == "source.tanstack.com") {
        reload_detail(s);
    }
}

fn request_list(s: &mut State, manual: bool) {
    if s.review.list_job.is_pending() { return; }
    let client = client(s);
    if let Some(wake) = &s.wake { s.review.list_job.set_waker(wake.clone()); }
    s.review.loaded_at = Some(Instant::now());
    s.review.activity_at = s.review.loaded_at;
    s.review.activity_job.cancel();
    s.review.list_job.request((), move |_| client.review::<Queue>(json!({"action": "list", "refresh": manual})));
}

fn load_detail(s: &mut State, pr: PrRef) {
    let client = client(s);
    if let Some(wake) = &s.wake { s.review.detail_job.set_waker(wake.clone()); }
    s.review.confirm_override = false;
    s.review.detail_target = Some(pr.clone());
    s.review.detail_error = None;
    s.review.detail_job.request((), move |_| client.review::<Detail>(json!({"action": "read", "ref": pr})));
}

fn reload_detail(s: &mut State) {
    if s.review.action_job.is_pending() || s.review.detail_job.is_pending() { return; }
    if let Some(d) = &s.review.detail { load_detail(s, d.item.pr.clone()); }
}

fn select(s: &mut State, item: &Item) {
    if s.review.selected.as_ref() != Some(&item.key) {
        s.review.deselect();
        s.review.selected = Some(item.key.clone());
        s.review.notice = None;
    }
    load_detail(s, item.pr.clone());
}

/// Applies finished requests, keeps the list fresh and loads proof pictures one at a time.
pub(crate) fn poll(s: &mut State) -> bool {
    let mut changed = false;
    let mut trim = false;
    if let Some(result) = s.review.list_job.take() {
        changed = true;
        match result {
            Ok(queue) => {
                s.review.list_error = None;
                s.review.startup_events.clear();
                s.review.queue = Some(queue);
                s.review.index_pending();
                s.review.chat_pr_at = s.review.loaded_at;
            }
            Err(error) => {
                s.review.list_error = Some(error);
                s.review.chat_pr_at = None;
            }
        }
    }
    if let Some(result) = s.review.detail_job.take() {
        changed = true;
        match result {
            Ok(detail) if s.review.selected.as_ref() == Some(&detail.item.key)
                && s.review.detail_target.as_ref() == Some(&detail.item.pr) => {
                if let Some(queue) = &mut s.review.queue
                    && let Some(item) = queue.items.iter_mut().find(|i| i.key == detail.item.key && i.pr == detail.item.pr) {
                    *item = detail.item.clone();
                    s.review.index_pending();
                }
                s.review.detail = Some(detail);
                trim = true;
            }
            Ok(_) => s.review.detail_error = Some("The host returned a different pull request.".into()),
            Err(error) => s.review.detail_error = Some(error),
        }
    }
    if let Some(result) = s.review.action_job.take() {
        changed = true;
        match result {
            Ok(Done::Reopened(key, draft)) => {
                if s.review.selected.as_ref() == Some(&key) {
                    s.review.deselect();
                    s.review.filter = Filter::ToReview;
                }
                s.review.notice = Some((true, if draft { "Cleared. This draft will appear when ready." } else { "Moved back to review." }.into()));
                s.review.loaded_at = None;
                s.review.chat_pr_at = None;
            }
            Ok(Done::Approved(key, message) | Done::Sent(key, message)) => {
                s.review.compose = None;
                s.review.confirm_override = false;
                s.review.notice = Some((true, message));
                if let Some(pr) = s.review.queue.as_ref()
                    .and_then(|q| q.items.iter().find(|i| i.key == key)).map(|i| i.pr.clone()) {
                    load_detail(s, pr);
                }
                s.review.loaded_at = None;
                s.review.chat_pr_at = None;
            }
            Err(error) => s.review.notice = Some((false, error)),
        }
    }
    if let Some((id, image)) = s.review.image_job.take() {
        s.review.images.push((id, image));
        trim = true;
        changed = true;
    }
    let proof_shown = s.show_review && s.review.detail.is_some();
    if trim || proof_shown != s.review.proof_shown {
        s.review.proof_shown = proof_shown;
        s.review.trim_images(PROOF_IMAGE_BYTES);
    }
    if let Some(result) = s.review.save_job.take() {
        s.review.notice = Some(match result { Ok(name) => (true, format!("Saved {name}.")), Err(e) => (false, e) });
        changed = true;
    }
    if s.review.chat_pr_at.is_some_and(|at| at.elapsed() >= CHAT_PR_FRESHNESS) {
        s.review.chat_pr_at = None;
        changed = true;
    }
    if let Some(Ok(events)) = s.review.activity_job.take()
        && let Some(queue) = &mut s.review.queue {
        let mut updates = events.into_iter().map(|event| ((event.pr.project_id.clone(), event.key.clone()), event))
            .collect::<HashMap<_, _>>();
        for event in &mut queue.pull_events {
            if let Some(update) = updates.remove(&(event.pr.project_id.clone(), event.key.clone()))
                && *event != update {
                *event = update;
                changed = true;
                s.review.loaded_at = None;
            }
        }
        if !updates.is_empty() {
            queue.pull_events.extend(updates.into_values());
            changed = true;
            s.review.loaded_at = None;
        }
    }
    // Leave the flag queued if an older list is still loading.
    if !s.review.list_job.is_pending() && s.chat_updates.as_ref()
        .is_some_and(|updates| updates.take(crate::host::chat_updates::PULL_REQUESTS)) {
        s.review.loaded_at = None;
    }
    let due = if s.show_review { REFRESH_OPEN } else { REFRESH_CLOSED };
    if s.catalog_loaded && s.surfaces.client.scopes().can_read
        && s.review.loaded_at.is_none_or(|at| at.elapsed() >= due) {
        request_list(s, false);
    } else if s.catalog_loaded && s.surfaces.client.scopes().can_read
        && s.review.queue.is_some() && !s.review.list_job.is_pending() && !s.review.activity_job.is_pending()
        && s.review.activity_at.is_some_and(|at| at.elapsed() >= REFRESH_ACTIVITY) {
        let client = client(s);
        s.review.activity_at = Some(Instant::now());
        if let Some(wake) = &s.wake { s.review.activity_job.set_waker(wake.clone()); }
        s.review.activity_job.request((), move |_| client.review(json!({"action": "activity"})));
    }
    // A closed page loads nothing: its images can be dropped, and would only load again.
    if proof_shown && !s.review.image_job.is_pending() && let Some(detail) = &s.review.detail {
        let next = detail.proof.iter().find(|p| p.is_image() && s.review.image(&p.id).is_none()).map(|p| p.id.clone());
        if let Some(id) = next {
            let client = client(s);
            if let Some(wake) = &s.wake { s.review.image_job.set_waker(wake.clone()); }
            s.review.image_job.request(id, move |id| {
                let image = client.review_proof(&id).and_then(|bytes| {
                    let image = ImageCache::new(Arc::new(|| {})).load_scaled(bytes, 1400., 1.);
                    image.wait().map_err(|_| "Couldn't show this image.".to_owned())?;
                    Ok(image)
                });
                (id, image)
            });
        }
    }
    changed
}

fn act(s: &mut State, body: Value, key: String, done: impl FnOnce(Value) -> Done + Send + 'static) {
    if s.review.action_job.is_pending() { return; }
    let client = client(s);
    if let Some(wake) = &s.wake { s.review.action_job.set_waker(wake.clone()); }
    s.review.notice = None;
    s.review.action_job.request((), move |_| client.review::<Value>(body).map(done));
    let _ = key;
}

fn approve(s: &mut State) {
    if s.review.detail_update().is_some() || s.review.detail_job.is_pending() { return; }
    let Some(detail) = &s.review.detail else { return };
    let item = &detail.item;
    let failing = item.checks.failed > 0;
    if failing && !s.review.confirm_override {
        s.review.confirm_override = true;
        return;
    }
    let key = item.key.clone();
    let project = item.project.title.clone().unwrap_or_default();
    let body = json!({"action": "approve", "ref": item.pr, "headSha": item.head_sha, "override": failing});
    act(s, body, key.clone(), move |value| {
        let merging = value.get("status").and_then(Value::as_str) == Some("merging");
        Done::Approved(key, if merging {
            "Approved. It merges on its own when the checks pass.".into()
        } else {
            format!("Merged into {project}.")
        })
    });
}

fn send_compose(s: &mut State) {
    if s.review.detail_update().is_some() || s.review.detail_job.is_pending() { return; }
    let Some(detail) = &s.review.detail else { return };
    let Some(compose) = &s.review.compose else { return };
    let text = compose.text.text.trim().to_owned();
    let item = &detail.item;
    let key = item.key.clone();
    let body = match compose.mode {
        Mode::Reject => {
            if text.is_empty() { return; }
            json!({"action": "reject", "ref": item.pr, "headSha": item.head_sha, "feedback": text, "comment": compose.comment})
        }
        Mode::Proof => json!({"action": "proof", "ref": item.pr, "note": text}),
    };
    let mode = compose.mode;
    act(s, body, key.clone(), move |value| {
        let to = value.get("sentTo").and_then(Value::as_str).unwrap_or("the project's bot").to_owned();
        Done::Sent(key, match mode {
            Mode::Reject => format!("Sent back to {to}. It returns here when the branch updates."),
            Mode::Proof => format!("Asked {to} for proof. It shows here when attached."),
        })
    });
}

fn save_proof(s: &mut State, proof: &Proof, tx: &mut Tx) {
    if s.review.save_job.is_pending() { return; }
    let id = proof.id.clone();
    let name = proof.name.clone();
    tx.save_file(FileDialogOptions { title: "Save proof".into(), file_name: Some(name.clone()), ..Default::default() },
        move |s: &mut State, result, _| {
            let path = match result {
                Ok(Some(path)) => path,
                Ok(None) => return,
                Err(error) => { s.review.notice = Some((false, error.to_string())); return; }
            };
            let client = client(s);
            if let Some(wake) = &s.wake { s.review.save_job.set_waker(wake.clone()); }
            s.review.save_job.request((), move |_| {
                client.review_proof(&id).and_then(|bytes| std::fs::write(&path, bytes).map_err(|e| e.to_string())).map(|_| name)
            });
        });
}

fn status_tone(status: &str, c: &Colors) -> Color {
    match status {
        "needs-review" | "updated" => c.accent,
        "changes-requested" => c.paused,
        "merging" => c.working,
        "merged" | "closed" | "draft" => crate::work_area_project::view::status_color(status, c),
        _ => c.muted,
    }
}

fn status_text(status: &str) -> &'static str {
    match status {
        "draft" => "Draft",
        "needs-review" => "Needs review",
        "updated" => "Updated",
        "changes-requested" => "Sent back",
        "merging" => "Merging",
        "merged" => "Merged",
        "closed" => "Closed",
        _ => "",
    }
}

fn chip(text: &str, fg: Color, bg: Color) -> El {
    row().h(22.).px(8.).items_center().radius(6.).continuous_corners().fill(bg)
        .child(label(text, BADGE, fg).max_lines(1))
}

/// A quiet outlined pill, with a colored dot when it carries a state.
fn pill(text: &str, dot: Option<Color>, c: &Colors) -> El {
    row().h(24.).px(9.).gap(6.).items_center().radius(7.).continuous_corners().border(1., c.edge)
        .children(dot.map(|dot| el().size(6., 6.).radius(3.).fill(dot).a11y_hidden()))
        .child(label(text, BADGE, c.secondary).max_lines(1))
}

fn checks_chip(counts: &Counts, c: &Colors) -> Option<El> {
    if counts.total == 0 { return None; }
    Some(if counts.failed > 0 {
        pill(&format!("{} failing", counts.failed), Some(c.error), c)
    } else if counts.pending > 0 {
        pill(&format!("{} running", counts.pending), Some(c.paused), c)
    } else {
        pill("Checks passed", Some(c.working), c)
    })
}

/// A small mark for a row: the checks' state at a glance.
fn checks_mark(counts: &Counts, s: &State, c: &Colors) -> Option<El> {
    if counts.total == 0 { return None; }
    Some(if counts.failed > 0 {
        glyph(&crate::hugeicons::CANCEL, 13., c.error).label("Checks failing").role("img")
    } else if counts.pending > 0 {
        activity::working_glyph(&s.activity, 11., 12., "Checks running")
    } else {
        glyph(&icons::CHECK, 13., c.working).label("Checks passed").role("img")
    })
}

#[derive(Clone, Copy)]
enum Look {
    Primary,
    Danger,
    Secondary,
}

fn button_el(key: &str, name: &str, icon: Option<&'static rune::Icon>, look: Look, enabled: bool, c: &Colors) -> El {
    let (fill, fg, edge) = match (look, enabled) {
        (_, false) => (c.well, c.muted, None),
        (Look::Primary, true) => (c.action, c.on_action, None),
        (Look::Danger, true) => (c.error, c.on_action, None),
        (Look::Secondary, true) => (c.card, c.text, Some(c.edge)),
    };
    let mut button = row().key(key).h(30.).px(12.).gap(6.).items_center().justify_center().radius(8.).continuous_corners()
        .fill(fill).role("button").label(name).focusable(true).press_on_return().disabled(!enabled).no_window_drag();
    if let Some(edge) = edge { button = button.border(1., edge); }
    if let Some(icon) = icon { button = button.child(glyph(icon, 14., fg).a11y_hidden()); }
    button = button.child(label(name, LABEL, fg).max_lines(1).a11y_hidden());
    if enabled {
        button.cursor(Cursor::Pointer).hover_fill(match look { Look::Secondary => c.hover, _ => fill.alpha(0.88) })
    } else { button }
}

fn icon_button(key: &str, name: &str, icon: &'static rune::Icon, c: &Colors) -> El {
    el().key(key).size(30., 30.).center().radius(8.).continuous_corners().hover_fill(c.hover)
        .role("button").label(name).help(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .no_window_drag().child(glyph(icon, 15., c.secondary).a11y_hidden())
}

fn header(c: &Colors) -> El {
    row().w_full().min_h(52.).pr(12.).pl(14.).gap(8.).items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
}

fn when(at: &str, now: i64) -> String {
    if at.is_empty() { return String::new(); }
    crate::work_area_project::models::relative_time(at, now)
}

fn counts(queue: &Queue, filter: Filter) -> usize {
    queue.items.iter().filter(|i| filter.matches(&i.status)).count()
}

fn segments(s: &State, c: &Colors) -> El {
    let panel = &s.review;
    let mut bar = list_well(row(), c, 11.).w_full().h(36.).padding(4.).gap(2.).role("tablist");
    for filter in Filter::ALL {
        let n = panel.queue.as_ref().map_or(0, |q| counts(q, filter));
        let on = panel.filter == filter;
        let mut tab = row().key(filter.key()).grow(1.).h_full().gap(5.).justify_center().items_center().radius(7.)
            .continuous_corners().cursor(Cursor::Pointer).focusable(true).press_on_return().role("tab").checked(on)
            .label(format!("{} {n}", filter.name()))
            .child(label(filter.name(), if on { crate::desktop_surfaces::ui::META_ON } else { META }, if on { c.text } else { c.secondary.mix(c.text, 0.35) }).max_lines(1).a11y_hidden());
        if n > 0 && filter != Filter::Done {
            tab = tab.child(label(&n.to_string(), BADGE, if on { c.text } else { c.muted }).a11y_hidden());
        }
        tab = tab.on_press(move |s: &mut State| s.review.filter = filter);
        bar = bar.child(if on { selected_fill(tab, c) } else { tab.hover_fill(c.hover) });
    }
    bar
}

pub(super) fn chat_events<'a>(s: &'a State, project: Option<&'a Channel>) -> Vec<(i64, &'a PullEvent)> {
    use crate::work_area_project::models::parse_timestamp;
    let scope = match &s.page {
        Page::Main => None,
        Page::Project(_) | Page::Worker { .. } => match project.and_then(|p| p.project_id.as_deref()) {
            Some(id) => Some(id),
            None => return Vec::new(),
        },
        _ => return Vec::new(),
    };
    let oldest = s.older.as_ref().and_then(|_| s.older_messages.iter().chain(&s.messages)
        .find_map(|m| parse_timestamp(m.chronology()?.0)));
    let mut events = s.review.queue.as_ref().map_or(&s.review.startup_events, |queue| &queue.pull_events).iter()
        .filter(|item| scope.is_none_or(|id| id == item.pr.project_id))
        .filter(|item| match &s.page {
            Page::Worker { thread, .. } => item.thread_ids.contains(thread),
            _ => true,
        })
        .filter_map(|item| {
            let at = item.activity_at.as_deref().and_then(parse_timestamp).or_else(|| parse_timestamp(&item.created_at))?;
            oldest.is_none_or(|start| at >= start).then_some((at, item))
        }).collect::<Vec<_>>();
    events.sort_by_key(|(opened, item)| (*opened, &item.key));
    events
}

pub(super) fn open_project_pulls(s: &mut State, project_id: &str, title: &str, tx: &mut Tx) {
    let single = s.review.pending_project(project_id)
        .filter(|(_, count)| *count == 1)
        .map(|(item, _)| (item.key.clone(), item.pr.clone()));
    if s.embedded {
        if let Some((key, pr)) = single {
            s.open_review();
            s.review.deselect();
            s.review.selected = Some(key);
            load_detail(s, pr);
        } else {
            s.work_area_state.open_inset_pulls(project_id, title);
            tx.focus_when_shown("project-pulls-back", false);
        }
    } else {
        let link = single.as_ref().map(|(_, pr)| (pr.host.as_str(), pr.repository.as_str(), pr.number));
        s.show_project_pulls(project_id, title, link);
        if link.is_none() { tx.focus_when_shown("pulls-search-input", tx.by_keys()); }
    }
}

pub(super) fn chat_event(item: &PullEvent, verified_merge: bool, column: f32, embedded: bool, c: &Colors) -> El {
    let pr = item.pr.clone();
    let name = item.project_title.clone();
    let number = format!("#{}", pr.number);
    let key = item.key.clone();
    let url = item.url.clone();
    let state = if verified_merge { "merged" } else { &item.state };
    let failed = item.checks_failing && matches!(state, "open" | "draft");
    let tone = if failed { c.error } else { crate::work_area_project::view::status_color(state, c) };
    let (status, icon) = match state {
        "merged" => ("Merged", &crate::hugeicons::GIT_MERGE),
        "closed" => ("Closed", &icons::PULL_REQUEST_CLOSED),
        _ if failed => ("Checks failed", &icons::CHECKS_FAILED),
        "draft" => ("Draft", &crate::hugeicons::GIT_PULL_REQUEST),
        _ => ("Opened", &crate::hugeicons::GIT_PULL_REQUEST),
    };
    let description = format!("{status} pull request {name} {number}: {}", item.title);
    let prefix = if state == "draft" { format!("Draft {number}") } else { number };
    activity_row(format!("chat-review/{key}"), column, embedded, tone, icon, [label(&prefix, LABEL, c.text)], &item.title, false, c)
        .role("link").label(description.clone()).help(description)
        .on_press_tx(move |s: &mut State, tx| {
            if pr.host == "source.tanstack.com" {
                if !pull_request_links::source_link(&url, &pr.repository, pr.number) { return; }
                if !s.review.source_detail() {
                    if let crate::ChatLink::System(link) = s.route_chat_link(&url) { let _ = tx.open_url(&link); }
                    return;
                }
            }
            if s.embedded {
                s.open_review();
                s.review.deselect();
                s.review.selected = Some(key.clone());
                load_detail(s, pr.clone());
            } else {
                s.show_project_pulls(&pr.project_id, &name, Some((&pr.host, &pr.repository, pr.number)));
            }
        })
}

fn list_view(s: &State, c: &Colors) -> El {
    let panel = &s.review;
    let now = crate::work_area_project::models::now_secs();
    let mut top = header(c).child(label("Review", LABEL, c.text));
    if panel.waiting() > 0 {
        top = top.child(chip(&panel.waiting().to_string(), c.on_action, c.action));
    }
    top = top.child(el().grow(1.));
    if panel.list_job.is_pending() {
        top = top.child(activity::working_glyph(&s.activity, 12., 13., "Refreshing"));
    }
    top = top.child(icon_button("review-refresh", "Refresh", &crate::hugeicons::REFRESH, c).disabled(panel.list_job.is_pending()).on_press(refresh));
    let mut body = col().w_full().px(8.).pb(16.).gap(12.);
    match &panel.queue {
        None if panel.list_error.is_some() => {
            body = body.child(label(panel.list_error.as_deref().unwrap_or(""), META, c.error).px(8.).pt(12.).wrap().role("alert"));
        }
        None => {
            body = body.child(row().px(8.).pt(12.).child(activity::working_glyph(&s.activity, 12., 13., "Loading")));
        }
        Some(queue) => {
            let items = queue.items.iter().filter(|i| panel.filter.matches(&i.status)).collect::<Vec<_>>();
            if items.is_empty() {
                body = body.child(col().w_full().pt(40.).gap(8.).items_center()
                    .child(glyph(&icons::CHECK, 18., c.muted).a11y_hidden())
                    .child(label(if !queue.errors.is_empty() { "Some projects couldn’t be checked" } else if panel.filter == Filter::ToReview { "All caught up" } else { "Nothing here" }, NAV_ITEM, c.muted)));
            }
            let mut projects: Vec<(&str, &str, Vec<&Item>)> = Vec::new();
            let mut groups = HashMap::new();
            let mut names = HashMap::new();
            for item in items {
                let title = item.project.title.as_deref().unwrap_or("Project");
                let index = *groups.entry(item.pr.project_id.as_str()).or_insert_with(|| {
                    *names.entry(title).or_insert(0) += 1;
                    projects.push((title, &item.pr.project_id, Vec::new()));
                    projects.len() - 1
                });
                projects[index].2.push(item);
            }
            for (title, project_id, list) in projects {
                let mut group = col().key(format!("review-project/{project_id}")).w_full().gap(1.)
                    .child(row().w_full().px(10.).h(28.).gap(8.).items_center()
                        .child(project_mark(s, project_id, title, 18., c))
                        .child(label(title, NAV_ITEM, c.secondary).grow(1.).min_w(0.).max_lines(1))
                        .child(label(&list.len().to_string(), BADGE, c.muted)));
                if names[title] > 1 {
                    group = group.child(label(&list[0].pr.repository, META, c.muted).px(10.).truncate());
                }
                for item in list { group = group.child(list_row(s, item, now, c)); }
                body = body.child(group);
            }
            if !queue.errors.is_empty() {
                body = body.child(label(&format!("{} couldn't be checked", queue.errors.len()), BADGE, c.muted).px(10.)
                    .help(queue.errors.iter().take(4).map(|e| format!("{}: {}", e.title, e.message)).collect::<Vec<_>>().join("\n")));
            }
        }
    }
    col().key("review-list").w_full().h_full().min_h(0.)
        .child(top)
        .child(row().w_full().px(10.).py(10.).child(segments(s, c)))
        .child(col().w_full().grow(1.).min_h(0.).scroll(ScrollSpec { stick_bottom: false }).child(body))
}

fn list_row(s: &State, item: &Item, now: i64, c: &Colors) -> El {
    let selected = s.review.selected.as_ref() == Some(&item.key);
    let tone = status_tone(&item.status, c);
    // Meta wraps onto a second line instead of clipping words; the title takes two lines.
    let source = match item.pr.host.as_str() {
        "source.tanstack.com" => label("Source", META, c.secondary),
        "origin.cursor.com" => label("Cursor", META, c.secondary),
        "github.com" => glyph(&icons::GITHUB, 13., c.secondary).role("img").label("GitHub").help("GitHub"),
        host => label(host, META, c.secondary),
    };
    let mut meta = row().w_full().gap(8.).items_center().min_w(0.).flex_wrap()
        .child(source)
        .child(label(&format!("#{}", item.pr.number), CODE_META, c.muted));
    if item.changed_files > 0 || item.additions > 0 || item.deletions > 0 {
        meta = meta.child(row().gap(3.).items_center()
            .child(label(&format!("+{}", item.additions), CODE_META, c.working.alpha(0.85)))
            .child(label(&format!("−{}", item.deletions), CODE_META, c.error.alpha(0.8))));
    }
    if item.status == "updated" { meta = meta.child(label("Updated", META, c.accent)); }
    if item.status == "changes-requested" { meta = meta.child(label("Waiting", META, c.paused)); }
    if item.mergeability == "conflicting" { meta = meta.child(label("Conflicts", META, c.error)); }
    if item.is_draft { meta = meta.child(label("Draft", META, c.muted)); }
    if !item.by_tot { meta = meta.child(label(item.author.as_deref().unwrap_or("external"), META, c.muted).max_lines(1)); }
    let mut marks = row().gap(8.).items_center();
    if item.proof_count > 0 {
        marks = marks.child(glyph(&crate::hugeicons::IMAGE, 13., c.secondary).label(format!("{} proof", item.proof_count)).role("img"));
    }
    if let Some(mark) = checks_mark(&item.checks, s, c) { marks = marks.child(mark); }
    let pick = item.clone();
    let row_el = row().key(format!("review/{}", item.key)).w_full().min_h(54.).px(10.).py(8.).gap(10.).items_start().radius(9.)
        .hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return().role("button")
        .label(format!("{}, {}", item.title, status_text(&item.status)))
        .child(el().size(18., 20.).center().child(glyph(&crate::hugeicons::GIT_PULL_REQUEST, 15., tone)).a11y_hidden())
        .child(col().grow(1.).shrink().min_w(0.).gap(2.)
            .child(row().w_full().gap(8.).items_start()
                .child(label(&item.title, NAV, c.text).grow(1.).shrink().min_w(0.).wrap().max_lines(2))
                .child(label(&when(&item.updated_at, now), META, c.muted)))
            .child(row().w_full().gap(8.).items_start().child(meta.grow(1.).shrink().min_w(0.)).child(marks)))
        .on_press_tx(move |s: &mut State, tx: &mut Tx| {
            select(s, &pick);
            tx.focus_when_shown("review-detail-title", tx.by_keys());
        });
    if selected { selected_fill(row_el, c) } else { row_el }
}

fn section(title: &str, c: &Colors) -> El {
    label(title, SECTION, c.muted)
}

fn proof_view(s: &State, detail: &Detail, c: &Colors) -> El {
    let mut tiles = row().w_full().gap(8.).flex_wrap();
    for proof in &detail.proof {
        let id = proof.id.clone();
        let tile = if proof.is_image() {
            let frame = el().size(160., 104.).radius(8.).continuous_corners().clip_rounded(8.).fill(c.well).border(1., c.edge_soft);
            let picture = match s.review.image(&proof.id) {
                Some(Ok(image)) => frame.pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                Some(Err(_)) => frame.center().child(glyph(&crate::hugeicons::IMAGE, 18., c.muted)),
                None => frame.center().child(activity::working_glyph(&s.activity, 11., 12., "Loading")),
            };
            el().key(format!("review-proof/{}", proof.id)).cursor(Cursor::Pointer).focusable(true)
                .press_on_return().role("button").label(format!("View {}", proof.name)).help(proof.name.clone())
                .child(picture)
                .on_press(move |s: &mut State| s.review.viewer = Some(id.clone()))
        } else {
            let file = proof.clone();
            col().key(format!("review-proof/{}", proof.id)).w(160.).h(104.).padding(12.)
                .radius(8.).continuous_corners().fill(c.well).border(1., c.edge_soft).hover_fill(c.well_hover)
                .cursor(Cursor::Pointer).focusable(true).press_on_return().role("button")
                .label(format!("Save {}", proof.name)).help(format!("Save {}", proof.name))
                .child(row().w_full().items_center()
                    .child(glyph(if proof.is_video() { &crate::hugeicons::CAMERA } else { &crate::hugeicons::FILE }, 16., c.secondary).a11y_hidden())
                    .child(el().grow(1.))
                    .child(glyph(&crate::hugeicons::DOWNLOAD, 14., c.muted).a11y_hidden()))
                .child(el().grow(1.))
                .child(label(&proof.name, META, c.text).w_full().max_lines(1))
                .on_press_tx(move |s: &mut State, tx: &mut Tx| save_proof(s, &file, tx))
        };
        tiles = tiles.child(tile);
    }
    tiles
}

/// Request changes, ask for proof and approve: compact, in the header.
fn actions(s: &State, detail: &Detail, c: &Colors) -> Option<El> {
    let panel = &s.review;
    let item = &detail.item;
    if item.pr.host == "source.tanstack.com" || item.state != "open" || panel.compose.is_some() { return None; }
    let busy = panel.action_job.is_pending() || panel.detail_job.is_pending();
    let conflicting = item.mergeability == "conflicting";
    let pending = item.checks.pending > 0 || item.is_draft || item.blockers.iter().any(|b| b.kind == "behind");
    let merging = item.status == "merging";
    let can_approve = !busy && !conflicting && detail.can_merge && !merging && item.head_sha.is_some();
    let (approve_name, look) = if panel.confirm_override { ("Merge anyway", Look::Danger) }
        else if merging { ("Approved", Look::Primary) }
        else if pending { ("Approve", Look::Primary) }
        else { ("Merge", Look::Primary) };
    let mut approve_button = button_el("review-approve", approve_name, Some(&icons::CHECK), look, can_approve, c);
    if can_approve { approve_button = approve_button.on_press(approve); }
    if pending && !merging { approve_button = approve_button.help("Merges when checks pass"); }
    if conflicting { approve_button = approve_button.help("Has conflicts"); }
    let retry = item.status == "changes-requested";
    if item.is_draft && !retry { return None; }
    let can_reject = !busy;
    let mut reject_button = button_el("review-reject", if retry { "Retry changes" } else { "Request changes" }, None, Look::Secondary, can_reject, c);
    if can_reject {
        reject_button = reject_button.on_press_tx(|s: &mut State, tx: &mut Tx| {
            let mut text = TextEdit::default();
            let previous = s.review.detail.as_ref().filter(|d| d.item.status == "changes-requested")
                .and_then(|d| d.item.decision.as_ref()?.feedback.clone());
            let comment = previous.is_none();
            if let Some(feedback) = previous { text.text = feedback; }
            s.review.compose = Some(Compose { mode: Mode::Reject, text, comment });
            s.review.confirm_override = false;
            tx.focus_when_shown("review-compose", true);
        });
    }
    let mut proof_button = icon_button("review-ask-proof", "Ask for proof", &crate::hugeicons::CAMERA, c);
    if !busy {
        proof_button = proof_button.on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.review.compose = Some(Compose { mode: Mode::Proof, text: TextEdit::default(), comment: false });
            tx.focus_when_shown("review-compose", true);
        });
    }
    if retry {
        let mut clear = button_el("review-reopen", if item.is_draft { "Clear request" } else { "Back to review" }, None, Look::Secondary, !busy, c);
        if !busy {
            clear = clear.on_press(|s: &mut State| {
                let Some(item) = s.review.detail.as_ref().map(|d| &d.item) else { return };
                let key = item.key.clone();
                let body = json!({"action": "reopen", "ref": item.pr, "headSha": item.head_sha});
                act(s, body, key.clone(), move |value| Done::Reopened(key, value["status"] == "draft"));
            });
        }
        return Some(row().gap(6.).items_center().child(proof_button).child(clear).child(reject_button));
    }
    Some(row().gap(6.).items_center()
        .children(busy.then(|| activity::working_glyph(&s.activity, 12., 13., "Working")))
        .child(proof_button)
        .child(reject_button)
        .child(approve_button))
}

fn compose_view(s: &State, compose: &Compose, c: &Colors) -> El {
    let busy = s.review.action_job.is_pending();
    let (placeholder, send) = match compose.mode {
        Mode::Reject => ("What needs to change?", "Send back"),
        Mode::Proof => ("What should it show? (optional)", "Ask for proof"),
    };
    let ready = !busy && !s.review.detail_job.is_pending() && s.review.detail_update().is_none()
        && (compose.mode == Mode::Proof || !compose.text.text.trim().is_empty());
    let mut send_button = button_el("review-compose-send", send, None, Look::Primary, ready, c);
    if ready { send_button = send_button.on_press(send_compose); }
    let mut footer = row().w_full().gap(6.).items_center();
    if compose.mode == Mode::Reject {
        let on = compose.comment;
        footer = footer.child(row().key("review-compose-comment").h(28.).px(6.).gap(7.).items_center().radius(7.)
            .hover_fill(c.hover).cursor(Cursor::Pointer).role("checkbox").checked(on).focusable(true).press_on_return()
            .label("Comment on the pull request")
            .child(el().size(15., 15.).radius(4.).center().border(1.5, if on { c.action } else { c.edge })
                .fill(if on { c.action } else { c.card }).children(on.then(|| glyph(&icons::CHECK, 10., c.on_action))))
            .child(label("Comment on PR", META, c.secondary))
            .on_press(|s: &mut State| if let Some(compose) = &mut s.review.compose { compose.comment = !compose.comment }));
    }
    footer = footer.child(el().grow(1.))
        .child(button_el("review-compose-cancel", "Cancel", None, Look::Secondary, !busy, c)
            .on_press(|s: &mut State| s.review.compose = None))
        .child(send_button);
    col().key("review-compose-card").w_full().gap(8.).padding(10.).radius(12.).continuous_corners()
        .fill(c.composer).border_gradient(1., c.edge_top, c.edge)
        .child(rune::auto_grow(text_input(&compose.text, BODY).w_full().wrap_anywhere().key("review-compose")
            .label(placeholder).color(c.text).placeholder(placeholder, c.muted).max_len(8000).px(4.)
            .on_edit(|s: &mut State| &mut s.review.compose.as_mut().expect("composing").text)
            .on_submit(|s: &mut State, _| send_compose(s)), 2, 8))
        .child(footer)
}

fn detail_view(s: &State, detail: &Detail, c: &Colors, narrow: bool) -> El {
    let panel = &s.review;
    let item = &detail.item;
    let now = crate::work_area_project::models::now_secs();
    let url = item.url.clone();
    let (open_label, open_icon) = match item.pr.host.as_str() {
        "github.com" => ("Open on GitHub", &icons::GITHUB),
        "source.tanstack.com" => ("Open on Source", &crate::hugeicons::EXTERNAL_LINK),
        "origin.cursor.com" => ("Open in Cursor", &crate::hugeicons::EXTERNAL_LINK),
        _ => ("Open pull request", &crate::hugeicons::EXTERNAL_LINK),
    };
    let mut top = header(c);
    if narrow {
        top = top.child(icon_button("review-back", "Back", &icons::CHEVRON_LEFT, c)
            .on_press(|s: &mut State| s.review.deselect()));
    }
    top = top
        .child(row().grow(1.).shrink().min_w(0.).gap(6.).items_center()
            .child(project_mark(s, &item.pr.project_id, item.project.title.as_deref().unwrap_or("Project"), 20., c))
            .child(label(item.project.title.as_deref().unwrap_or(""), LABEL, c.text).max_lines(1).shrink().min_w(0.))
            .child(label(&format!("#{}", item.pr.number), LABEL, c.muted))
            .child(label(&item.head_branch, CODE_META, c.muted).max_lines(1).shrink().min_w(0.)))
        .child(icon_button("review-open-github", open_label, open_icon, c)
            .on_press_tx(move |_: &mut State, tx: &mut Tx| { let _ = tx.open_url(&url); }));
    let update = panel.detail_update();
    let actions = if update.is_none() { actions(s, detail, c) } else { None };
    let actions_in_header = !narrow;
    let mut header_actions = None;
    let mut footer_actions = None;
    if actions_in_header { header_actions = actions; } else { footer_actions = actions; }
    top = top.children(header_actions);

    let mut body = col().w_full().max_w(860.).gap(18.).px(20.).pt(14.).pb(24.);
    if let Some((ok, text)) = &panel.notice {
        body = body.child(row().w_full().gap(8.).items_center()
            .child(glyph(if *ok { &icons::CHECK } else { &crate::hugeicons::CANCEL }, 13., if *ok { c.working } else { c.error }).a11y_hidden())
            .child(label(text, META, if *ok { c.secondary } else { c.error }).wrap().grow(1.).min_w(0.))
            .role(if *ok { "status" } else { "alert" }));
    }
    if let Some(message) = update {
        let ready = !panel.action_job.is_pending() && !panel.detail_job.is_pending();
        body = body.child(row().w_full().gap(10.).items_center()
            .child(label(message, META, if panel.detail_error.is_some() { c.error } else { c.secondary })
                .wrap().grow(1.).min_w(0.).role("status"))
            .child(button_el("review-update-available", "Reload", Some(&crate::hugeicons::REFRESH),
                Look::Secondary, ready, c).on_press(reload_detail)));
    }
    if let Some(compose) = &panel.compose { body = body.child(compose_view(s, compose, c)); }
    if panel.confirm_override && update.is_none() {
        body = body.child(label("Checks are failing.", META, c.error).role("alert"));
    }

    body = body.child(label(&item.title, TextStyle::new(18., 600.).lh(24.), c.text).key("review-detail-title")
        .w_full().wrap().focusable(true).selectable(true));
    let tone = status_tone(&item.status, c);
    let mut chips = row().w_full().gap(6.).items_center().flex_wrap()
        .child(pill(status_text(&item.status), Some(tone), c));
    if update.is_none() {
        if let Some(checks) = checks_chip(&item.checks, c) { chips = chips.child(checks); }
    } else {
        chips = chips.child(pill("Showing previous details", Some(c.paused), c));
    }
    for blocker in item.blockers.iter().filter(|b| !b.kind.starts_with("checks")) {
        chips = chips.child(pill(&blocker.text, blocker.blocking.then_some(c.error), c));
    }
    chips = chips.child(pill(&format!("+{} −{}", item.additions, item.deletions), None, c))
        .child(pill(&format!("{} files", item.changed_files), None, c));
    if let Some(decision) = item.decision.as_ref().filter(|_| item.status != "needs-review") {
        chips = chips.child(label(&when(&decision.at, now), META, c.muted));
    }
    if narrow && update.is_none() {
        chips = chips.child(icon_button("review-detail-refresh", "Refresh pull request", &crate::hugeicons::REFRESH, c)
            .disabled(panel.detail_job.is_pending() || panel.action_job.is_pending()).on_press(reload_detail));
    }
    body = body.child(chips);
    if let Some(task) = item.task.as_ref().and_then(|t| t.title.as_deref()) {
        body = body.child(label(task, BODY, c.prose).wrap());
    }
    if let Some(feedback) = item.decision.as_ref().and_then(|d| d.feedback.as_deref())
        .filter(|_| matches!(item.status.as_str(), "changes-requested" | "updated")) {
        body = body.child(row().w_full().gap(10.)
            .child(el().w(3.).h_full().radius(2.).fill(c.paused))
            .child(label(feedback, META, c.prose).grow(1.).min_w(0.).wrap().selectable(true)));
    }
    if !detail.proof.is_empty() {
        body = body.child(col().w_full().gap(8.).child(section("Proof", c)).child(proof_view(s, detail, c)));
    }
    let description = clean_description(&detail.body);
    if !description.is_empty() {
        let lines = description.lines().count();
        let shown = if panel.body_open || lines <= BODY_LINES { description.clone() }
            else { description.lines().take(BODY_LINES).collect::<Vec<_>>().join("\n") };
        let mut description = col().w_full().gap(6.).child(section("Description", c)).child(prose(&shown, c));
        if lines > BODY_LINES {
            let open = panel.body_open;
            description = description.child(row().key("review-body-more").h(24.).items_center().cursor(Cursor::Pointer)
                .role("button").focusable(true).press_on_return().label(if open { "Show less" } else { "Show more" })
                .child(label(if open { "Show less" } else { "Show more" }, META, c.accent))
                .on_press(|s: &mut State| s.review.body_open = !s.review.body_open));
        }
        body = body.child(description);
    }
    if !detail.all_checks.is_empty() {
        let checks = &detail.all_checks;
        let compact = checks.partition_point(|check| check.rank() < 2).max(8);
        let shown = if panel.checks_open { checks.len() } else { compact };
        let title = if update.is_some() { "Previous checks" } else { "Checks" };
        let mut heading = row().w_full().items_center().gap(8.).child(section(title, c));
        if checks.len() > compact {
            let name = if panel.checks_open { "Show fewer checks".into() } else { format!("Show all {} checks", checks.len()) };
            heading = heading.child(el().grow(1.)).child(row().key("review-all-checks").h(26.).px(6.)
                .items_center().radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer)
                .role("button").focusable(true).press_on_return().label(name.clone())
                .child(label(&name, META, c.accent).a11y_hidden())
                .on_press(|s: &mut State| s.review.checks_open = !s.review.checks_open));
        }
        let mut list = col().w_full().gap(0.);
        for check in checks.iter().take(shown) {
            let mark = match check.rank() {
                0 => glyph(&crate::hugeicons::CANCEL, 12., c.error),
                1 => activity::working_glyph(&s.activity, 10., 11., "Running"),
                _ => glyph(&icons::CHECK, 12., c.working),
            };
            let mut line = row().w_full().h(30.).px(8.).gap(10.).items_center().radius(7.)
                .child(el().w(14.).center().child(mark).a11y_hidden())
                .child(label(&check.name, NAV_ITEM, c.text).grow(1.).min_w(0.).max_lines(1))
                .children(check.description.as_deref().filter(|d| !d.is_empty())
                    .map(|d| label(d, META, c.muted).max_lines(1).shrink().min_w(0.).max_w(280.)));
            let spoken = format!("{}, {}", check.name, check.status.replace('-', " "));
            line = line.label(spoken.clone()).help(spoken);
            if let Some(url) = check.url.clone().filter(|u| u.starts_with("https://")) {
                line = line.hover_fill(c.hover).cursor(Cursor::Pointer).role("link").focusable(true).press_on_return()
                    .on_press_tx(move |_: &mut State, tx: &mut Tx| { let _ = tx.open_url(&url); });
            }
            list = list.child(line);
        }
        body = body.child(col().w_full().gap(6.).child(heading).child(list));
    }
    let mut page = col().key("review-detail").w_full().h_full().min_h(0.)
        .child(top)
        .child(col().w_full().grow(1.).shrink().min_h(0.).items_center().scroll(ScrollSpec { stick_bottom: false }).child(body));
    if let Some(actions) = footer_actions {
        page = page.child(row().w_full().px(14.).py(10.).justify_end().border_sides([1., 0., 0., 0.], c.edge_soft).child(actions));
    }
    page
}

/// A pull request body with its headings and bullets drawn plainly, not as raw markdown.
fn prose(text: &str, c: &Colors) -> El {
    let style = rune_kit::MarkdownStyle::neutral(c.dark);
    rune_kit::Markdown::new(text).wrap_anywhere(true).autolink(true).selectable(true)
        .on_link_tx(|_: &mut State, href, tx| { let _ = tx.open_url(href); })
        .render(&style).w_full().min_w(0.)
}

/// A pull request body as a reviewer wants it: Markdown with forge HTML removed. Collapsed
/// `<details>` blocks (bot changelogs, commit lists, notes) and HTML comments are dropped, and
/// any other tags are stripped to their text so nothing shows as raw markup.
pub(super) fn clean_description(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    let lower = |s: &str| s.to_ascii_lowercase();
    loop {
        let l = lower(rest);
        let next = [l.find("<details"), l.find("<!--")].into_iter().flatten().min();
        let Some(at) = next else { out.push_str(rest); break };
        out.push_str(&rest[..at]);
        let tail = &l[at..];
        let close = if tail.starts_with("<!--") { ("-->", 3) } else { ("</details>", 10) };
        match tail.find(close.0) {
            Some(end) => rest = &rest[at + end + close.1..],
            None => break,
        }
    }
    let mut text = String::with_capacity(out.len());
    let mut chars = out.chars().peekable();
    while let Some(ch) = chars.next() {
        let tag = ch == '<' && chars.peek().is_some_and(|n| n.is_ascii_alphabetic() || *n == '/');
        if !tag { text.push(ch); continue; }
        let mut name = String::new();
        for n in chars.by_ref() {
            if n == '>' { break; }
            name.push(n);
        }
        let name = name.trim_start_matches('/').split([' ', '/']).next().unwrap_or("").to_ascii_lowercase();
        if matches!(name.as_str(), "br" | "p" | "li" | "div" | "h1" | "h2" | "h3" | "h4" | "tr") { text.push('\n'); }
    }
    let mut lines = Vec::new();
    for line in text.lines() {
        if line.trim().is_empty() && lines.last().is_some_and(|l: &&str| l.trim().is_empty()) { continue; }
        lines.push(line);
    }
    lines.join("\n").trim().replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
}

fn viewer_view(s: &State, id: &str, c: &Colors) -> El {
    let name = s.review.detail.as_ref().and_then(|d| d.proof.iter().find(|p| p.id == id)).map(|p| p.name.clone()).unwrap_or_default();
    let picture = match s.review.image(id) {
        Some(Ok(image)) => el().w_full().grow(1.).min_h(0.).pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
            .role("img").label(name.clone()),
        Some(Err(error)) => el().w_full().grow(1.).center().child(label(error, META, c.muted)),
        None => el().w_full().grow(1.).center().child(activity::working_glyph(&s.activity, 12., 13., "Loading")),
    };
    col().key("review-viewer").w_full().h_full().min_h(0.)
        .child(row().w_full().min_h(52.).px(14.).gap(8.).items_center().border_sides([0., 0., 1., 0.], c.edge_soft)
            .child(label(&name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
            .child(icon_button("review-viewer-close", "Close", &crate::hugeicons::CANCEL, c)
                .on_press(|s: &mut State| s.review.viewer = None)))
        .child(col().w_full().grow(1.).min_h(0.).padding(16.).child(picture))
}

fn review_prompt(panel: &Panel, c: &Colors) -> El {
    let mut prompt = col().w_full().h_full().center().gap(10.).px(24.)
        .child(glyph(&crate::hugeicons::GIT_PULL_REQUEST, 22., c.muted).a11y_hidden());
    if let Some(item) = panel.queue.iter().flat_map(|q| &q.items).find(|i| panel.filter.matches(&i.status)) {
        let pick = item.clone();
        prompt = prompt
            .child(label("Select a pull request", NAV, c.text))
            .child(label("See its description, checks and changes.", LABEL, c.secondary).wrap())
            .child(button_el("review-open-first", &format!("Open #{}", item.pr.number), None, Look::Secondary, true, c)
                .help(format!("{} · {}", item.pr.repository, item.title))
                .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                    select(s, &pick);
                    tx.focus_when_shown("review-detail-title", tx.by_keys());
                }));
    } else if panel.list_error.is_some() {
        prompt = prompt.child(button_el("review-retry", "Retry", None, Look::Secondary, true, c).on_press(refresh));
    }
    prompt
}

/// The whole Review page.
pub(super) fn page(s: &State, c: &Colors, width: f32) -> El {
    let panel = &s.review;
    let narrow = width < 760.;
    let main = if let Some(id) = &panel.viewer {
        Some(viewer_view(s, id, c))
    } else if let Some(detail) = &panel.detail {
        Some(detail_view(s, detail, c, narrow))
    } else if panel.selected.is_some() {
        Some(col().w_full().h_full().center()
            .child(match &panel.detail_error {
                Some(error) => col().max_w(420.).px(16.).gap(12.).items_center()
                    .child(label(error, META, c.error).wrap().role("alert"))
                    .child(button_el("review-detail-retry", "Retry", None, Look::Secondary, true, c)
                        .on_press(|s: &mut State| {
                            if let Some(pr) = s.review.detail_target.clone() { load_detail(s, pr); }
                        }))
                    .child(button_el("review-back-to-list", "Back to list", None, Look::Secondary, true, c)
                        .on_press(|s: &mut State| s.review.deselect())),
                None => activity::working_glyph(&s.activity, 12., 13., "Loading"),
            }))
    } else { None };
    let body = if narrow {
        main.unwrap_or_else(|| list_view(s, c))
    } else {
        row().w_full().h_full().min_h(0.)
            .child(col().w(360.).h_full().min_h(0.).border_sides([0., 1., 0., 0.], c.edge_soft).child(list_view(s, c)))
            .child(col().grow(1.).shrink().min_w(0.).h_full().min_h(0.)
                .child(main.unwrap_or_else(|| review_prompt(panel, c))))
    };
    panel_frame(col().key("review-page").grow(1.).shrink().min_w(0.).h_full().min_h(0.).child(body), c)
}

#[cfg(test)]
mod tests {

    #[test]
    fn descriptions_drop_forge_html_and_collapsed_blocks() {
        let body = "Bumps the group.\n\nUpdates `a` from 1 to 2\n<details>\n<summary>Changelog</summary>\n<p>noise</p>\n</details>\n<!-- hidden -->\nSee <a href=\"x\">the notes</a> &amp; <strong>more</strong>.";
        let out = super::clean_description(body);
        assert!(!out.contains('<'), "{out}");
        assert!(!out.contains("noise") && !out.contains("hidden"), "{out}");
        assert!(out.contains("Updates `a` from 1 to 2"), "{out}");
        assert!(out.contains("See the notes & more."), "{out}");
    }
    use super::super::super::{Page, on_key, view};
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Image, ImageCache, Key, KeyEvent, Runtime};
    use serde_json::json;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    fn item(number: u64, status: &str, project: &str) -> serde_json::Value {
        json!({
            "key": format!("github.com/me/app#{number}"),
            "ref": {"projectId": "p1", "host": "github.com", "repository": "me/app", "number": number},
            "project": {"id": "p1", "title": project}, "title": format!("Change {number}"),
            "url": format!("https://github.com/me/app/pull/{number}"), "state": "open", "headSha": "abc",
            "headBranch": "t3/x", "baseBranch": "main", "additions": 4, "deletions": 1, "changedFiles": 2,
            "updatedAt": "2026-12-09T10:00:00Z", "checks": {"passed": 3, "failed": 0, "pending": 0, "total": 3},
            "mergeability": "mergeable", "blockers": [], "status": status, "byTot": true, "proofCount": 0,
            "task": {"id": "w1", "title": "Add dark mode"},
        })
    }

    #[test]
    fn review_shows_active_checks_first_and_can_expand_past_thirty() {
        let mut s = state("http://127.0.0.1:1", false);
        s.show_review = true;
        s.catalog_loaded = true;
        let mut pull = item(7, "needs-review", "App");
        pull["headBranch"] = json!("feature/dark-mode");
        pull["allChecks"] = json!((0..40).map(|i| json!({
            "name": format!("Build {i}"),
            "status": match i { 39 => "failure", 38 => "pending", _ => "success" },
            "url": format!("https://ci.example/{i}")
        })).collect::<Vec<_>>());
        pull["checks"] = json!({"passed":38, "failed":1, "pending":1, "total":40});
        s.review.load_for_test(json!({"items":[pull]}), Some(pull));
        let mut rt = Runtime::new(s, view, (1010., 780.), Env::new(true, 1.));
        settle(&mut rt);
        let checks = |rt: &Runtime<super::State>| rt.elements().iter()
            .filter_map(|e| e.text.as_deref().filter(|text| text.starts_with("Build ")).map(str::to_owned))
            .collect::<Vec<_>>();
        let visible = checks(&rt);
        assert_eq!(&visible[..2], ["Build 39", "Build 38"]);
        assert!(visible.len() < 40);
        crate::tests::capture_surface(&mut rt, "review-checks", 1010, 780);
        press(&mut rt, "review-all-checks");
        settle(&mut rt);
        assert_eq!(checks(&rt).len(), 40);
        press(&mut rt, "review-all-checks");
        settle(&mut rt);
        assert_eq!(checks(&rt), visible);
        assert!(find(&rt, "review-detail-refresh").is_some());
    }

    #[test]
    fn review_keeps_a_decision_on_the_revision_the_user_saw() {
        let mut s = state("http://127.0.0.1:1", false);
        s.show_review = true;
        s.catalog_loaded = true;
        let mut pull = item(7, "needs-review", "App");
        pull["headBranch"] = json!("feature/dark-mode");
        s.review.load_for_test(json!({"items":[pull]}), Some(pull));
        let mut rt = Runtime::new(s, view, (1010., 620.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "review-approve").is_some());
        rt.update(|s, _| s.review.queue.as_mut().unwrap().items[0].checks.pending = 1);
        settle(&mut rt);
        assert_eq!(rt.state.review.detail_update(), Some("Check results changed."));
        rt.update(|s, _| s.review.queue.as_mut().unwrap().items[0].head_sha = Some("def".into()));
        settle(&mut rt);
        assert_eq!(rt.state.review.detail_update(), Some("New commits are available."));
        crate::tests::capture_surface(&mut rt, "review-updated", 1010, 620);
        assert!(find(&rt, "review-update-available").is_some());
        assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("Checks passed")));
        assert!(find(&rt, "review-approve").is_none());
        super::approve(&mut rt.state);
        assert!(!rt.state.review.action_job.is_pending());
    }

    #[test]
    fn source_review_offers_the_original_without_write_actions() {
        let mut s = state("http://127.0.0.1:1", false);
        s.show_review = true;
        s.catalog_loaded = true;
        let mut pull = item(1, "needs-review", "App");
        pull["ref"]["host"] = json!("source.tanstack.com");
        pull["key"] = json!("source.tanstack.com/me/app#1");
        pull["url"] = json!("https://source.tanstack.com/@me/app/pull/1");
        pull["canMerge"] = json!(true);
        let mut summary = pull.clone();
        summary["checks"] = json!({"total":0});
        s.review.load_for_test(json!({"items":[summary],"sourceDetail":true}), Some(pull));
        assert_eq!(s.review.detail_update(), None);
        let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "review-detail").is_some());
        assert!(rt.elements().iter().any(|e| e.label.as_deref() == Some("Open on Source")));
        for key in ["review-approve", "review-reject", "review-ask-proof"] {
            assert!(find(&rt, key).is_none());
        }
    }

    #[test]
    fn project_review_badge_opens_the_pending_pull_request() {
        let fixture = crate::work_area_client::project_fixture::Fixture::start();
        let mut s = state(&fixture.endpoint, false);
        s.work_area_state.set_client(fixture.client());
        let project = &mut s.catalog.project_bots[0];
        project.project_id = Some("demo".into());
        project.name = "Demo".into();
        project.workers.clear();
        project.working = false;
        s.page = Page::Project(project.id.clone());
        let mut pr = item(17, "needs-review", "Demo");
        pr["ref"]["projectId"] = json!("demo");
        pr["ref"]["repository"] = json!("example/demo");
        s.review.load_for_test(json!({"items":[pr],"waiting":1}), None);
        let mut rt = Runtime::new(s, view, (1180., 720.), Env::new(true, 1.));
        settle(&mut rt);
        press(&mut rt, "sidebar-review/project");
        assert!(rt.state.work_area);
        let tab = rt.state.work_area_state.active_tab().unwrap();
        let crate::work_area::WorkTabKind::Project(project) = &tab.kind else {
            panic!("expected a project PR tab");
        };
        assert_eq!(project.project_id, "demo");
        assert_eq!(project.extra.pull.as_ref().unwrap().number, 17);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while rt.find("pull-tab-summary").is_none() {
            assert!(std::time::Instant::now() < deadline, "PR details did not load");
            rt.update(|s, _| { s.work_area_state.poll(&s.catalog, true); });
            rt.invalidate();
            rt.frame(0.);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    #[test]
    fn startup_pull_events_yield_to_the_first_live_queue() {
        let mut s = state("http://127.0.0.1:1", false);
        let catalog = serde_json::from_value(json!({"projectBots": [], "pullEvents": [{
            "key": "github.com/me/app#7", "ref": {"projectId":"p1","repository":"me/app","number":7},
            "projectTitle":"App", "title":"Change", "state":"merged",
            "url":"https://github.com/me/app/pull/7", "createdAt":"2026-12-08T10:00:00Z"
        }]})).unwrap();
        s.refreshed(Ok(catalog));
        assert_eq!(super::chat_events(&s, None).len(), 1);
        assert!(s.review.chat_pr_snapshot().is_none());
        s.review.load_for_test(json!({}), None);
        assert!(super::chat_events(&s, None).is_empty());
    }

    #[test]
    fn worker_cards_require_the_same_project_and_an_explicit_thread_link() {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.project_bots[0].project_id = Some("p1".into());
        s.review.load_for_test(json!({"pullEvents": [{
            "key": "github.com/me/app#7", "ref": {"projectId":"p1","repository":"me/app","number":7},
            "projectTitle":"App", "title":"Change", "state":"merged", "threadIds":["a","b"],
            "url":"https://github.com/me/app/pull/7", "createdAt":"2026-12-08T10:00:00Z"
        }]}), None);
        for (thread, count) in [("a", 1), ("b", 1), ("other", 0)] {
            s.page = Page::Worker { project: "project".into(), thread: thread.into() };
            assert_eq!(super::chat_events(&s, s.catalog.project_bots.first()).len(), count);
        }
        s.page = Page::Worker { project: "project".into(), thread: "a".into() };
        s.catalog.project_bots[0].project_id = Some("p2".into());
        assert!(super::chat_events(&s, s.catalog.project_bots.first()).is_empty());
    }

    #[test]
    fn chat_reviews_follow_the_project_and_open_beside_the_conversation() {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.project_bots[0].project_id = Some("p1".into());
        let event = |number, project, state| json!({
            "key": format!("github.com/me/app#{number}"),
            "ref": {"projectId": project, "repository": "me/app", "number": number},
            "projectTitle": "App", "title": "Change", "state": state,
            "url": format!("https://github.com/me/app/pull/{number}"),
            "createdAt": "2026-12-08T10:00:00Z",
        });
        s.catalog_loaded = true;
        let mut failed = event(6, "p2", "open");
        failed["checksFailing"] = json!(true);
        failed["activityAt"] = json!("2026-12-08T12:00:00Z");
        s.review.load_for_test(json!({
            "items": [item(4, "needs-review", "App")], "waiting": 1,
            "chatPullRequests": [{
                "projectId":"p2", "host":"github.com", "repository":"me/app", "number":5,
                "url":"https://github.com/me/app/pull/5", "state":"open", "isDraft":true,
                "observedAt":1_797_600_629_000u64, "checksFailing":false
            }],
            "pullEvents": [event(1, "p1", "merged"), event(2, "p1", "closed"), event(3, "p2", "open"), event(5, "p2", "draft"), failed],
        }), None);
        s.page = Page::Main;
        s.messages = [("before", "09"), ("after", "11")].map(|(id, hour)| {
            serde_json::from_value(json!({
                "role": "assistant", "id": id, "text": format!("{id} [PR #5](https://github.com/me/app/pull/5)"),
                "createdAt": format!("2026-12-08T{hour}:00:00Z"),
            })).unwrap()
        }).into();
        let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "sidebar-review/project").is_some());
        assert_eq!(rt.elements().iter().filter(|el| el.help.as_deref() == Some("Draft pull request · me/app #5")).count(), 2);
        assert!(find(&rt, "Draft/https://github.com/me/app/pull/5").is_none());
        let event_y = find(&rt, "chat-review/github.com/me/app#3").unwrap()[1];
        assert!(find(&rt, "entry/before").unwrap()[1] < event_y);
        assert!(event_y < find(&rt, "entry/after").unwrap()[1]);
        assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some("Needs review")));
        assert!(find(&rt, "chat-review/github.com/me/app#4").is_none());
        assert!(find(&rt, "entry/after").unwrap()[1] < find(&rt, "chat-review/github.com/me/app#6").unwrap()[1]);
        for status in ["Opened", "Merged", "Closed", "Draft", "Checks failed"] {
            assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some(status)));
        }
        for number in ["#1", "#2", "#3", "Draft #5", "#6"] {
            assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some(number)));
        }
        rt.update(|s, _| s.page = Page::Project("project".into()));
        settle(&mut rt);
        assert!(find(&rt, "chat-review/github.com/me/app#3").is_none());
        press(&mut rt, "chat-review/github.com/me/app#1");
        assert!(rt.state.work_area && !rt.state.show_review);
        assert!(matches!(&rt.state.page, Page::Project(id) if id == "project"));
    }

    #[test]
    fn identically_named_projects_keep_distinct_review_groups_and_a_keyboard_entry_point() {
        let mut s = state("http://127.0.0.1:1", false);
        s.show_review = true;
        let mut second = item(2, "updated", "App");
        second["ref"]["projectId"] = json!("p2");
        second["project"]["id"] = json!("p2");
        second["ref"]["repository"] = json!("other/app");
        second["key"] = json!("github.com/other/app#2");
        s.review.load_for_test(json!({"items": [item(1, "needs-review", "App"), second]}), None);
        let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 1.));
        settle(&mut rt);
        for key in ["review-project/p1", "review-project/p2", "review-open-first"] {
            assert!(find(&rt, key).is_some(), "{key}");
        }
        for repo in ["me/app", "other/app"] {
            assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(repo)));
        }
        press(&mut rt, "review-open-first");
        assert_eq!(rt.state.review.selected.as_deref(), Some("github.com/me/app#1"));
    }

    #[test]
    fn review_badges_follow_status_changes_and_narrow_load_errors_have_an_exit() {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog_loaded = true;
        s.show_review = true;
        s.review.load_for_test(json!({"items": [
            item(1, "needs-review", "App"), item(2, "updated", "App")
        ]}), None);
        assert_eq!(s.review.project_summary("p1").unwrap().0, 2);
        s.review.queue.as_mut().unwrap().items[0].status = "closed".into();
        s.review.index_pending();
        let (count, title) = s.review.project_summary("p1").unwrap();
        assert_eq!(count, 1);
        assert!(title.contains("#2"));
        let (pending, _) = s.review.pending_project("p1").unwrap();
        s.review.detail_target = Some(pending.pr.clone());
        s.review.selected = Some("github.com/me/app#2".into());
        s.review.detail_error = Some("Host unavailable".into());
        let mut rt = Runtime::new(s, view, (390., 740.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "review-detail-retry").is_some());
        press(&mut rt, "review-back-to-list");
        settle(&mut rt);
        assert!(rt.state.review.selected.is_none() && rt.state.review.detail_target.is_none());
        assert!(find(&rt, "review/github.com/me/app#2").is_some());
    }

    #[test]
    fn the_queue_filters_by_status_and_opens_a_pull_request_for_a_decision() {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog_loaded = true;
        s.show_review = true;
        let mut site = item(3, "updated", "Site");
        site["ref"]["projectId"] = json!("p2");
        site["project"]["id"] = json!("p2");
        s.review.load_for_test(json!({
            "items": [item(1, "needs-review", "App"), item(2, "changes-requested", "App"), site],
            "waiting": 2, "errors": [],
        }), None);
        let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        crate::tests::capture_surface(&mut rt, "review", 1200, 800);
        assert_eq!(rt.state.review.waiting(), 2);
        assert!(find(&rt, "review/github.com/me/app#1").is_some());
        assert!(find(&rt, "review/github.com/me/app#3").is_some(), "updated pull requests are back to review");
        assert!(find(&rt, "review/github.com/me/app#2").is_none());
        press(&mut rt, "review-filter/sent-back");
        settle(&mut rt);
        assert!(find(&rt, "review/github.com/me/app#2").is_some());

        let mut detail = item(2, "changes-requested", "App");
        detail["body"] = json!("Adds a toggle.");
        detail["allChecks"] = json!([{"name": "ci", "status": "success"}]);
        detail["proof"] = json!([]);
        detail["decision"] = json!({"state": "rejected", "at": "2026-12-09T09:00:00Z", "feedback": "Persist the toggle."});
        rt.state.review.load_for_test(json!({"items": [item(2, "changes-requested", "App")], "waiting": 0}), Some(detail));
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "review-detail").is_some());
        // Sent back: no approving until the branch updates.
        assert!(find(&rt, "review-approve").is_none());
        assert!(find(&rt, "review-reopen").is_some());
        press(&mut rt, "review-reject");
        settle(&mut rt);
        let retry = rt.state.review.compose.as_ref().unwrap();
        assert_eq!(retry.text.text, "Persist the toggle.");
        assert!(!retry.comment);
        rt.state.review.compose = None;
        rt.invalidate();
        settle(&mut rt);
        press(&mut rt, "review-ask-proof");
        settle(&mut rt);
        assert!(find(&rt, "review-compose").is_some());
        rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
        settle(&mut rt);
        if find(&rt, "review-compose").is_some() {
            rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
            settle(&mut rt);
        }
        assert!(find(&rt, "review-compose").is_none(), "Escape closes the feedback box first");
        assert!(rt.state.show_review);
    }

    /// Serves proof images and records each request. An id starting "slow" waits for `release`,
    /// and one starting "lost" drops the connection the first time.
    struct ProofHost { url: String, asked: Arc<Mutex<Vec<String>>>, release: std::sync::mpsc::Sender<()> }
    fn proof_host() -> ProofHost {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::<String>::new()));
        let (release, gate) = std::sync::mpsc::channel();
        let log = asked.clone();
        std::thread::spawn(move || for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let lines: Vec<String> = BufReader::new(&stream).lines().map_while(Result::ok).take_while(|l| !l.is_empty()).collect();
            let Some(id) = lines.first().and_then(|l| l.split("/api/review/proof?id=").nth(1)?.split(' ').next()) else { continue };
            let first = !log.lock().unwrap().iter().any(|seen| seen == id);
            log.lock().unwrap().push(id.to_owned());
            if id.starts_with("lost") && first { continue; }
            if id.starts_with("slow") { let _ = gate.recv(); }
            let body = include_bytes!("../../assets/icon.png");
            let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = stream.write_all(body);
        });
        ProofHost { url, asked, release }
    }

    fn open_proof(s: &mut super::State, number: u64, ids: &[&str]) {
        let mut pull = item(number, "needs-review", "App");
        pull["proof"] = ids.iter().map(|id| json!({"id": id, "name": "s.png", "type": "image"})).collect();
        s.show_review = true;
        s.review.load_for_test(json!({"items": [pull]}), Some(pull));
        super::poll(s);
    }

    /// Polls until nothing is loading, then a few times more to catch a repeat request.
    fn finish_proof(s: &mut super::State) {
        let end = Instant::now() + Duration::from_secs(30);
        let mut quiet = 0;
        while quiet < 5 {
            assert!(Instant::now() < end, "proof images never settled");
            super::poll(s);
            quiet = if s.review.image_job.is_pending() { 0 } else { quiet + 1 };
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn held(s: &super::State) -> Vec<&str> { s.review.images.iter().map(|(id, _)| id.as_str()).collect() }

    // About 10 MiB decoded, so seven pass the budget.
    fn big_image() -> Result<Image, String> {
        let image = ImageCache::new(Arc::new(|| {})).rgba(1400, 1400, vec![255u8; 1400 * 1400 * 4]);
        image.wait().unwrap();
        Ok(image)
    }

    #[test]
    fn proof_larger_than_the_budget_loads_once_and_shrinks_when_left() {
        let host = proof_host();
        let mut s = state(&host.url, false);
        let ids = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"];
        s.review.images.push(("old".into(), big_image()));
        s.review.images.extend(ids[..7].iter().map(|id| (id.to_string(), big_image())));
        open_proof(&mut s, 1, &ids);
        finish_proof(&mut s);
        assert_eq!(held(&s), ids, "everything on screen stays and older images go");
        assert_eq!(*host.asked.lock().unwrap(), ["a8"]);

        let bytes = |s: &super::State| s.review.images.iter().filter_map(|(_, i)| i.as_ref().ok()).map(Image::decoded_bytes).sum::<usize>();
        assert!(bytes(&s) > super::PROOF_IMAGE_BYTES);
        s.show_review = false;
        finish_proof(&mut s);
        assert!(bytes(&s) <= super::PROOF_IMAGE_BYTES);
        assert_eq!(host.asked.lock().unwrap().len(), 1, "a closed page loads nothing");

        s.show_review = true;
        finish_proof(&mut s);
        assert_eq!(held(&s).len(), ids.len());
        assert_eq!(*host.asked.lock().unwrap(), ["a8", "a1"], "reopening loads only what was dropped");

        s.review.deselect();
        finish_proof(&mut s);
        assert!(bytes(&s) <= super::PROOF_IMAGE_BYTES);
        assert_eq!(host.asked.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_late_proof_image_is_kept_within_the_budget_and_never_blocks_the_next() {
        let host = proof_host();
        let mut s = state(&host.url, false);
        open_proof(&mut s, 1, &["slow1"]);
        assert!(s.review.image_job.is_pending());
        s.review.deselect();
        open_proof(&mut s, 2, &["b1"]);
        host.release.send(()).unwrap();
        finish_proof(&mut s);
        assert_eq!(held(&s), ["slow1", "b1"]);

        // Lands after the page closed.
        open_proof(&mut s, 3, &["slow2", "c2"]);
        s.show_review = false;
        host.release.send(()).unwrap();
        finish_proof(&mut s);
        assert_eq!(held(&s), ["slow1", "b1", "slow2"]);

        // Going back costs nothing, and lands behind a pull request that fills the budget.
        open_proof(&mut s, 1, &["slow1"]);
        finish_proof(&mut s);
        assert_eq!(*host.asked.lock().unwrap(), ["slow1", "b1", "slow2"]);
        let full = ["d1", "d2", "d3", "d4", "d5", "d6", "d7"];
        open_proof(&mut s, 4, &["slow3"]);
        s.review.deselect();
        s.review.images.extend(full.iter().map(|id| (id.to_string(), big_image())));
        open_proof(&mut s, 5, &full);
        host.release.send(()).unwrap();
        finish_proof(&mut s);
        assert_eq!(held(&s), full, "a late image for another pull request does not displace this one");
        assert_eq!(host.asked.lock().unwrap().len(), 4);
    }

    #[test]
    fn a_dropped_proof_image_retries_only_after_reopening() {
        let host = proof_host();
        let mut s = state(&host.url, false);
        open_proof(&mut s, 1, &["lost1", "a2"]);
        finish_proof(&mut s);
        assert!(s.review.image("lost1").unwrap().is_err());
        assert!(s.review.image("a2").unwrap().is_ok());
        let asked = || host.asked.lock().unwrap().iter().filter(|id| *id == "lost1").count();
        let before = asked();
        finish_proof(&mut s);
        assert_eq!(asked(), before, "a failure on screen is not retried in a loop");
        s.review.deselect();
        super::poll(&mut s);
        assert!(s.review.image("lost1").is_none());
        open_proof(&mut s, 1, &["lost1", "a2"]);
        finish_proof(&mut s);
        assert!(s.review.image("lost1").unwrap().is_ok());
        assert_eq!(host.asked.lock().unwrap().iter().filter(|id| *id == "a2").count(), 1);
    }
}
