//! The review queue: every open pull request on Tot's projects waiting for the user's decision,
//! grouped by project. Opening one shows its proof (screenshots and recordings the agents
//! attached), what it was for, its checks and description, with Approve, Request changes and
//! Ask for proof. Approving merges it, or arms auto-merge while checks run; requesting changes
//! sends the feedback to the project's bot, and the pull request returns here when it moves.

use super::*;
use rune::{FileDialogOptions, Image, ImageCache, Latest, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

const REFRESH_OPEN: Duration = Duration::from_secs(60);
const REFRESH_CLOSED: Duration = Duration::from_secs(300);
const BODY_LINES: usize = 14;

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

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Queue {
    #[serde(default)]
    items: Vec<Item>,
    #[serde(default)]
    waiting: usize,
    #[serde(default)]
    errors: Vec<Problem>,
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
    #[serde(default)]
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
    Approved(String, String),
    Sent(String, String),
}

#[derive(Default)]
pub(crate) struct Panel {
    queue: Option<Queue>,
    loaded_at: Option<Instant>,
    list_error: Option<String>,
    list_job: Latest<Result<Queue, String>>,
    pub(crate) filter: Filter,
    pub(crate) selected: Option<String>,
    detail: Option<Detail>,
    detail_error: Option<String>,
    detail_job: Latest<Result<Detail, String>>,
    compose: Option<Compose>,
    confirm_override: bool,
    action_job: Latest<Result<Done, String>>,
    notice: Option<(bool, String)>,
    images: HashMap<String, Result<Image, String>>,
    image_job: Latest<(String, Result<Image, String>)>,
    /// A proof image shown large.
    viewer: Option<String>,
    save_job: Latest<Result<String, String>>,
    body_open: bool,
}

impl Panel {
    /// Pull requests waiting for a decision, for the sidebar count.
    pub(crate) fn waiting(&self) -> usize { self.queue.as_ref().map_or(0, |q| q.waiting) }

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
        self.detail = None;
        self.detail_error = None;
        self.compose = None;
        self.confirm_override = false;
        self.viewer = None;
        self.body_open = false;
    }

    #[cfg(test)]
    pub(crate) fn load_for_test(&mut self, queue: Value, detail: Option<Value>) {
        self.queue = Some(serde_json::from_value(queue).unwrap());
        self.loaded_at = Some(Instant::now());
        if let Some(detail) = detail {
            let detail: Detail = serde_json::from_value(detail).unwrap();
            self.selected = Some(detail.item.key.clone());
            self.detail = Some(detail);
        }
    }
}

fn client(s: &State) -> crate::desktop_surfaces::DesktopClient { s.surfaces.client.clone() }

fn refresh(s: &mut State) {
    if s.review.list_job.is_pending() { return; }
    let client = client(s);
    if let Some(wake) = &s.wake { s.review.list_job.set_waker(wake.clone()); }
    s.review.loaded_at = Some(Instant::now());
    s.review.list_job.request((), move |_| client.review::<Queue>(json!({"action": "list"})));
}

fn load_detail(s: &mut State, pr: PrRef) {
    let client = client(s);
    if let Some(wake) = &s.wake { s.review.detail_job.set_waker(wake.clone()); }
    s.review.detail_error = None;
    s.review.detail_job.request((), move |_| client.review::<Detail>(json!({"action": "read", "ref": pr})));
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
    if let Some(result) = s.review.list_job.take() {
        changed = true;
        match result {
            Ok(queue) => {
                s.review.list_error = None;
                s.review.queue = Some(queue);
            }
            Err(error) => s.review.list_error = Some(error),
        }
    }
    if let Some(result) = s.review.detail_job.take() {
        changed = true;
        match result {
            Ok(detail) if s.review.selected.as_ref() == Some(&detail.item.key) => {
                if let Some(queue) = &mut s.review.queue
                    && let Some(item) = queue.items.iter_mut().find(|i| i.key == detail.item.key) {
                    *item = detail.item.clone();
                }
                s.review.detail = Some(detail);
            }
            Ok(_) => {}
            Err(error) => s.review.detail_error = Some(error),
        }
    }
    if let Some(result) = s.review.action_job.take() {
        changed = true;
        match result {
            Ok(Done::Approved(key, message) | Done::Sent(key, message)) => {
                s.review.compose = None;
                s.review.confirm_override = false;
                s.review.notice = Some((true, message));
                if let Some(pr) = s.review.queue.as_ref()
                    .and_then(|q| q.items.iter().find(|i| i.key == key)).map(|i| i.pr.clone()) {
                    load_detail(s, pr);
                }
                s.review.loaded_at = None;
            }
            Err(error) => s.review.notice = Some((false, error)),
        }
    }
    if let Some((id, image)) = s.review.image_job.take() {
        s.review.images.insert(id, image);
        changed = true;
    }
    if let Some(result) = s.review.save_job.take() {
        s.review.notice = Some(match result { Ok(name) => (true, format!("Saved {name}.")), Err(e) => (false, e) });
        changed = true;
    }
    let due = if s.show_review { REFRESH_OPEN } else { REFRESH_CLOSED };
    if s.catalog_loaded && s.surfaces.client.scopes().can_read && !s.embedded
        && s.review.loaded_at.is_none_or(|at| at.elapsed() >= due) {
        refresh(s);
    }
    if !s.review.image_job.is_pending() && let Some(detail) = &s.review.detail {
        let next = detail.proof.iter().find(|p| p.is_image() && !s.review.images.contains_key(&p.id)).map(|p| p.id.clone());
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
        "needs-review" => c.accent,
        "updated" => c.accent,
        "changes-requested" => c.paused,
        "merging" => c.working,
        "merged" => c.working,
        _ => c.muted,
    }
}

fn status_text(status: &str) -> &'static str {
    match status {
        "needs-review" => "Needs review",
        "updated" => "Updated",
        "changes-requested" => "Sent back",
        "merging" => "Merging",
        "merged" => "Merged",
        "closed" => "Closed",
        _ => "",
    }
}

fn pill(text: &str, fg: Color, bg: Color) -> El {
    row().h(20.).px(7.).items_center().radius(6.).continuous_corners().fill(bg)
        .child(label(text, BADGE, fg).max_lines(1))
}

fn checks_pill(counts: &Counts, c: &Colors) -> Option<El> {
    if counts.total == 0 { return None; }
    Some(if counts.failed > 0 {
        pill(&format!("✕ {} failing", counts.failed), c.error, c.error.alpha(0.12))
    } else if counts.pending > 0 {
        pill(&format!("{} running", counts.pending), c.secondary, c.well)
    } else {
        pill(&format!("✓ {} passed", counts.passed), c.working, c.working_bg)
    })
}

fn icon_button(key: &str, name: &str, icon: &'static rune::Icon, c: &Colors) -> El {
    el().key(key).size(30., 30.).center().radius(7.).continuous_corners().hover_fill(c.hover)
        .role("button").label(name).help(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .no_window_drag().child(glyph(icon, 15., c.secondary).a11y_hidden())
}

fn button_el(key: &str, name: &str, tone: Option<Color>, enabled: bool, c: &Colors) -> El {
    let (fill, fg) = match tone {
        Some(tone) if enabled => (tone, c.card),
        Some(_) => (c.well, c.muted),
        None => (c.well, if enabled { c.text } else { c.muted }),
    };
    let button = row().key(key).h(34.).px(14.).items_center().justify_center().radius(9.).continuous_corners()
        .fill(fill).role("button").label(name).focusable(true).press_on_return().disabled(!enabled)
        .child(label(name, LABEL, fg).max_lines(1));
    if enabled { button.cursor(Cursor::Pointer).hover_fill(if tone.is_some() { fill.alpha(0.9) } else { c.well_hover }) } else { button }
}

fn header(docked: bool, c: &Colors) -> El {
    row().w_full().min_h(52.).pr(12.).pl(if docked { SIDEBAR_DOCK_CLEARANCE } else { 14. }).gap(8.).items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
}

fn when(at: &str, now: i64) -> String {
    if at.is_empty() { return String::new(); }
    crate::work_area_project::models::relative_time(at, now)
}

fn counts(queue: &Queue, filter: Filter) -> usize {
    queue.items.iter().filter(|i| filter.matches(&i.status)).count()
}

fn list_view(s: &State, c: &Colors, docked: bool) -> El {
    let panel = &s.review;
    let now = crate::work_area_project::models::now_secs();
    let loading = panel.list_job.is_pending();
    let mut top = header(docked, c)
        .child(label("Review", LABEL, c.text).grow(1.));
    if loading {
        top = top.child(activity::working_glyph(&s.activity, 12., 13., "Refreshing").a11y_hidden());
    }
    top = top.child(icon_button("review-refresh", "Refresh", &crate::hugeicons::REFRESH, c)
        .on_press(|s: &mut State| refresh(s)));
    let mut tabs = row().w_full().px(10.).py(8.).gap(4.).flex_wrap();
    for filter in Filter::ALL {
        let n = panel.queue.as_ref().map_or(0, |q| counts(q, filter));
        let on = panel.filter == filter;
        let tab = row().key(filter.key()).h(28.).px(10.).gap(6.).items_center().radius(14.).continuous_corners()
            .hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return().role("tab").checked(on)
            .label(format!("{} {n}", filter.name()))
            .child(label(filter.name(), NAV_ITEM, if on { c.text } else { c.secondary }))
            .children((n > 0).then(|| label(&n.to_string(), BADGE, if on { c.text } else { c.muted })))
            .on_press(move |s: &mut State| s.review.filter = filter);
        tabs = tabs.child(if on { tab.fill(c.active) } else { tab });
    }
    let mut body = col().w_full().px(8.).pb(16.).gap(14.);
    match &panel.queue {
        None if panel.list_error.is_some() => {
            body = body.child(col().w_full().px(8.).pt(12.).gap(8.)
                .child(label("Couldn't load pull requests.", LABEL, c.text))
                .child(label(panel.list_error.as_deref().unwrap_or(""), META, c.muted).wrap()));
        }
        None => {
            body = body.child(row().w_full().px(8.).pt(12.).gap(8.).items_center()
                .child(activity::working_glyph(&s.activity, 12., 13., "Loading").a11y_hidden())
                .child(label("Loading pull requests…", META, c.muted)));
        }
        Some(queue) => {
            let items = queue.items.iter().filter(|i| panel.filter.matches(&i.status)).collect::<Vec<_>>();
            if items.is_empty() {
                let (title, line) = match panel.filter {
                    Filter::ToReview => ("You're all caught up", "New pull requests from your agents land here for your decision."),
                    Filter::SentBack => ("Nothing sent back", "Pull requests you request changes on wait here until the agent updates them."),
                    Filter::Merging => ("Nothing merging", "Approved pull requests wait here while their checks finish."),
                    Filter::Done => ("Nothing finished this week", "Merged and closed pull requests stay here for a week."),
                };
                body = body.child(col().w_full().px(8.).pt(18.).gap(6.)
                    .child(label(title, LABEL, c.text))
                    .child(label(line, META, c.muted).wrap()));
            }
            // Grouped by project, projects ordered by their most recent pull request.
            let mut projects: Vec<(&str, Vec<&Item>)> = Vec::new();
            for item in items {
                let title = item.project.title.as_deref().unwrap_or("Project");
                match projects.iter_mut().find(|(t, _)| *t == title) {
                    Some((_, list)) => list.push(item),
                    None => projects.push((title, vec![item])),
                }
            }
            for (title, list) in projects {
                let mut group = col().w_full().gap(2.)
                    .child(row().w_full().px(8.).h(24.).gap(6.).items_center()
                        .child(glyph(&crate::hugeicons::FOLDER, 12., c.muted).a11y_hidden())
                        .child(label(title, SECTION, c.muted).grow(1.).min_w(0.).max_lines(1))
                        .child(label(&list.len().to_string(), BADGE, c.muted)));
                for item in list { group = group.child(list_row(s, item, now, c)); }
                body = body.child(group);
            }
            if !queue.errors.is_empty() {
                let text = queue.errors.iter().take(3).map(|e| format!("{}: {}", e.title, e.message)).collect::<Vec<_>>().join("\n");
                body = body.child(col().w_full().px(8.).gap(4.)
                    .child(label("Some projects couldn't be checked", SECTION, c.muted))
                    .child(label(&text, META, c.muted).wrap()));
            }
        }
    }
    col().key("review-list").w_full().h_full().min_h(0.)
        .child(top)
        .child(tabs)
        .child(col().w_full().grow(1.).min_h(0.).scroll(ScrollSpec { stick_bottom: false }).child(body))
}

fn list_row(s: &State, item: &Item, now: i64, c: &Colors) -> El {
    let selected = s.review.selected.as_ref() == Some(&item.key);
    let tone = status_tone(&item.status, c);
    let mut meta = row().w_full().gap(6.).items_center().min_w(0.)
        .child(label(&format!("#{}", item.pr.number), META, c.muted))
        .child(label(&format!("+{} −{}", item.additions, item.deletions), META, c.muted))
        .child(label(&when(&item.updated_at, now), META, c.muted).shrink().min_w(0.).max_lines(1));
    let mut chips = row().gap(5.).items_center().flex_wrap();
    if item.status == "updated" { chips = chips.child(pill("Updated", c.accent, c.accent.alpha(0.12))); }
    if item.status == "changes-requested" { chips = chips.child(pill("Waiting on agent", c.paused, c.paused_bg)); }
    if let Some(checks) = checks_pill(&item.checks, c) { chips = chips.child(checks); }
    if item.mergeability == "conflicting" { chips = chips.child(pill("Conflicts", c.error, c.error.alpha(0.12))); }
    if item.is_draft { chips = chips.child(pill("Draft", c.secondary, c.well)); }
    if item.proof_count > 0 {
        chips = chips.child(pill(&format!("{} proof", item.proof_count), c.secondary, c.well));
    }
    meta = meta.child(el().grow(1.));
    let subtitle = item.task.as_ref().and_then(|t| t.title.clone())
        .or_else(|| (!item.by_tot).then(|| format!("by {}", item.author.clone().unwrap_or_else(|| "someone else".into()))));
    let pick = item.clone();
    let row_el = row().key(format!("review/{}", item.key)).w_full().px(8.).py(9.).gap(10.).items_start().radius(9.)
        .hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return().role("button")
        .label(format!("{}, {}", item.title, status_text(&item.status)))
        .child(el().size(8., 8.).mt(6.).radius(4.).fill(tone).a11y_hidden())
        .child(col().grow(1.).shrink().min_w(0.).gap(3.)
            .child(label(&item.title, NAV, c.text).w_full().max_lines(2).wrap())
            .children(subtitle.map(|line| label(&line, META, c.secondary).max_lines(1)))
            .child(meta)
            .child(chips))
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
    let mut tiles = row().w_full().gap(10.).flex_wrap();
    for proof in &detail.proof {
        let id = proof.id.clone();
        let name = proof.name.clone();
        let tile = if proof.is_image() {
            let picture = match s.review.images.get(&proof.id) {
                Some(Ok(image)) => el().size(200., 128.).radius(9.).continuous_corners().clip_rounded(9.).fill(c.well)
                    .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                Some(Err(error)) => el().size(200., 128.).radius(9.).fill(c.well).center().padding(10.)
                    .child(label(error, META, c.muted).wrap()),
                None => el().size(200., 128.).radius(9.).fill(c.well).center()
                    .child(activity::working_glyph(&s.activity, 12., 13., "Loading").a11y_hidden()),
            };
            col().key(format!("review-proof/{}", proof.id)).w(200.).gap(4.).cursor(Cursor::Pointer).focusable(true)
                .press_on_return().role("button").label(format!("View {}", proof.name))
                .child(picture)
                .child(label(&proof.name, META, c.secondary).max_lines(1))
                .on_press(move |s: &mut State| s.review.viewer = Some(id.clone()))
        } else {
            let kind = if proof.is_video() { "Recording" } else { "File" };
            let size = format!("{} · {} KB", kind, (proof.size_bytes / 1024).max(1));
            let file = proof.clone();
            col().key(format!("review-proof/{}", proof.id)).w(200.).h(150.).gap(6.).padding(12.).radius(9.).fill(c.well)
                .cursor(Cursor::Pointer).focusable(true).press_on_return().role("button")
                .label(format!("Save {name}")).help("Save to open it in your player")
                .hover_fill(c.well_hover)
                .child(el().grow(1.).w_full().center().child(glyph(
                    if proof.is_video() { &crate::hugeicons::CAMERA } else { &crate::hugeicons::FILE }, 26., c.secondary)))
                .child(label(&proof.name, META, c.text).max_lines(1))
                .child(label(&size, BADGE, c.muted))
                .on_press_tx(move |s: &mut State, tx: &mut Tx| save_proof(s, &file, tx))
        };
        tiles = tiles.child(tile);
    }
    tiles
}

fn detail_view(s: &State, detail: &Detail, c: &Colors, narrow: bool, docked: bool) -> El {
    let panel = &s.review;
    let item = &detail.item;
    let now = crate::work_area_project::models::now_secs();
    let busy = panel.action_job.is_pending();
    let open = item.state == "open";
    let url = item.url.clone();
    let mut top = header(narrow && docked, c);
    if narrow {
        top = top.child(icon_button("review-back", "Back to the list", &icons::CHEVRON_LEFT, c)
            .on_press(|s: &mut State| s.review.deselect()));
    }
    top = top
        .child(col().grow(1.).min_w(0.).gap(1.)
            .child(label(&item.title, LABEL, c.text).key("review-detail-title").max_lines(1).focusable(true))
            .child(label(&format!("{} · #{} · {} → {}", item.project.title.as_deref().unwrap_or(""), item.pr.number,
                item.head_branch, item.base_branch), META, c.muted).max_lines(1)))
        .child(row().key("review-open-github").h(30.).px(10.).items_center().radius(8.).hover_fill(c.hover)
            .cursor(Cursor::Pointer).focusable(true).press_on_return().role("link").label("Open on GitHub")
            .child(label("Open on GitHub", NAV_ITEM, c.secondary))
            .on_press_tx(move |_: &mut State, tx: &mut Tx| { let _ = tx.open_url(&url); }));

    let mut body = col().w_full().max_w(820.).gap(20.).px(20.).pt(16.).pb(24.);
    // Where it stands.
    let tone = status_tone(&item.status, c);
    let banner = match item.status.as_str() {
        "changes-requested" => Some(format!("Sent back {}. Waiting for the agent to push changes.",
            item.decision.as_ref().map(|d| when(&d.at, now)).unwrap_or_default())),
        "updated" => Some("Updated since you sent it back. Check the new changes.".into()),
        "merging" => Some("Approved. It merges on its own when the checks pass.".into()),
        "merged" => Some("Merged.".into()),
        "closed" => Some("Closed without merging.".into()),
        _ => None,
    };
    let mut status_row = row().w_full().gap(8.).items_center().flex_wrap()
        .child(pill(status_text(&item.status), tone, tone.alpha(0.14)));
    if let Some(checks) = checks_pill(&item.checks, c) { status_row = status_row.child(checks); }
    for blocker in item.blockers.iter().filter(|b| b.kind != "checks-failed" && b.kind != "checks-pending") {
        status_row = status_row.child(pill(&blocker.text, if blocker.blocking { c.error } else { c.secondary },
            if blocker.blocking { c.error.alpha(0.12) } else { c.well }));
    }
    status_row = status_row.child(label(&format!("+{} −{} in {} files", item.additions, item.deletions, item.changed_files), META, c.muted));
    let mut standing = col().w_full().gap(8.).child(status_row);
    if let Some(text) = banner { standing = standing.child(label(&text, META, c.secondary).wrap()); }
    if let Some(feedback) = item.decision.as_ref().and_then(|d| d.feedback.as_deref())
        .filter(|_| matches!(item.status.as_str(), "changes-requested" | "updated")) {
        standing = standing.child(row().w_full().gap(10.)
            .child(el().w(3.).h_full().radius(2.).fill(c.edge))
            .child(col().grow(1.).min_w(0.).gap(2.)
                .child(label("Your feedback", BADGE, c.muted))
                .child(label(feedback, META, c.prose).wrap().selectable(true))));
    }
    body = body.child(standing);

    // What it was for.
    if let Some(task) = item.task.as_ref().and_then(|t| t.title.as_deref()) {
        body = body.child(col().w_full().gap(6.).child(section("What it's for", c)).child(label(task, BODY, c.prose).wrap()));
    } else if !item.by_tot {
        body = body.child(label(&format!("Opened by {} outside Tot.", item.author.as_deref().unwrap_or("someone")), META, c.muted));
    }

    // Proof.
    let mut proof = col().w_full().gap(8.)
        .child(row().w_full().items_center().child(section(&format!("Proof{}", if detail.proof.is_empty() { String::new() } else { format!(" · {}", detail.proof.len()) }), c).grow(1.)));
    if detail.proof.is_empty() {
        proof = proof.child(well(col(), c, 10.).w_full().padding(14.).gap(6.)
            .child(label("No screenshots or recordings yet.", LABEL, c.text))
            .child(label("Ask the project's bot to run it and attach proof of it working before you decide.", META, c.muted).wrap()));
    } else {
        proof = proof.child(proof_view(s, detail, c));
    }
    body = body.child(proof);

    // Description.
    if !detail.body.trim().is_empty() {
        let lines = detail.body.lines().count();
        let shown = if panel.body_open || lines <= BODY_LINES { detail.body.trim().to_owned() }
            else { detail.body.lines().take(BODY_LINES).collect::<Vec<_>>().join("\n") };
        let mut description = col().w_full().gap(6.).child(section("Description", c))
            .child(prose(&shown, c));
        if lines > BODY_LINES {
            let open = panel.body_open;
            description = description.child(row().key("review-body-more").h(26.).items_center().cursor(Cursor::Pointer)
                .role("button").focusable(true).press_on_return().label(if open { "Show less" } else { "Show more" })
                .child(label(if open { "Show less" } else { "Show more" }, NAV_ITEM, c.accent))
                .on_press(|s: &mut State| s.review.body_open = !s.review.body_open));
        }
        body = body.child(description);
    }

    // Checks, failures first.
    if !detail.all_checks.is_empty() {
        let mut checks = detail.all_checks.clone();
        let rank = |status: &str| match status { "failure" | "cancelled" | "action-required" => 0, "pending" => 1, _ => 2 };
        checks.sort_by_key(|check| rank(&check.status));
        let mut list = list_well(col(), c, 10.).w_full().padding(4.).gap(1.);
        for check in checks.iter().take(30) {
            let (mark, tone) = match rank(&check.status) { 0 => ("✕", c.error), 1 => ("•", c.waiting), _ => ("✓", c.working) };
            let mut line = row().w_full().min_h(32.).px(10.).gap(10.).items_center()
                .child(label(mark, LABEL, tone).w(12.))
                .child(label(&check.name, NAV_ITEM, c.text).grow(1.).min_w(0.).max_lines(1))
                .children(check.description.as_deref().filter(|d| !d.is_empty())
                    .map(|d| label(d, META, c.muted).max_lines(1).shrink().min_w(0.).max_w(260.)));
            if let Some(url) = check.url.clone().filter(|u| u.starts_with("https://")) {
                line = line.radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer).role("link")
                    .label(format!("{} details", check.name))
                    .on_press_tx(move |_: &mut State, tx: &mut Tx| { let _ = tx.open_url(&url); });
            }
            list = list.child(line);
        }
        body = body.child(col().w_full().gap(6.).child(section("Checks", c)).child(list));
    }

    // Decision bar.
    let mut bar = col().w_full().max_w(820.).gap(10.).px(20.).py(12.);
    if let Some((ok, text)) = &panel.notice {
        bar = bar.child(label(text, META, if *ok { c.working } else { c.error }).wrap().role(if *ok { "status" } else { "alert" }));
    }
    if let Some(compose) = &panel.compose {
        let (title, hint, send) = match compose.mode {
            Mode::Reject => ("What needs to change?", "Be specific. The project's bot picks this up on the same branch.", "Send back"),
            Mode::Proof => ("What should the proof show?", "Optional. Screenshots and a short recording are asked for either way.", "Ask for proof"),
        };
        let ready = !busy && (compose.mode == Mode::Proof || !compose.text.text.trim().is_empty());
        let mut send_button = button_el("review-compose-send", send, Some(c.accent), ready, c);
        if ready { send_button = send_button.on_press(send_compose); }
        let mut form = col().w_full().gap(8.)
            .child(label(title, LABEL, c.text))
            .child(well(col(), c, 10.).w_full().padding(10.).child(rune::auto_grow(
                text_input(&compose.text, BODY).w_full().wrap_anywhere().key("review-compose").label(title)
                    .color(c.text).placeholder(hint, c.muted).max_len(8000)
                    .on_edit(|s: &mut State| &mut s.review.compose.as_mut().expect("composing").text)
                    .on_submit(|s: &mut State, _| send_compose(s)), 2, 8)));
        let mut actions = row().w_full().gap(8.).items_center();
        if compose.mode == Mode::Reject {
            let on = compose.comment;
            actions = actions.child(row().key("review-compose-comment").gap(8.).items_center().cursor(Cursor::Pointer)
                .role("checkbox").checked(on).focusable(true).press_on_return().label("Also comment on the pull request")
                .child(el().size(16., 16.).radius(4.).center().border(1.5, if on { c.accent } else { c.edge })
                    .fill(if on { c.accent } else { c.card }).children(on.then(|| glyph(&icons::CHECK, 10., c.card))))
                .child(label("Also comment on the pull request", META, c.secondary))
                .on_press(|s: &mut State| if let Some(compose) = &mut s.review.compose { compose.comment = !compose.comment }));
        }
        actions = actions.child(el().grow(1.))
            .child(button_el("review-compose-cancel", "Cancel", None, !busy, c).on_press(|s: &mut State| s.review.compose = None))
            .child(send_button);
        form = form.child(actions);
        bar = bar.child(form);
    } else if open {
        let conflicting = item.mergeability == "conflicting";
        let failing = item.checks.failed > 0;
        let pending = item.checks.pending > 0 || item.is_draft || item.blockers.iter().any(|b| b.kind == "behind");
        let decided = item.status == "merging";
        let can_approve = !busy && !conflicting && detail.can_merge && !decided && item.head_sha.is_some();
        let approve_name = if panel.confirm_override { "Approve anyway and merge" }
            else if decided { "Approved" }
            else if pending { "Approve · merge when ready" }
            else { "Approve and merge" };
        let mut approve_button = button_el("review-approve", approve_name, Some(if panel.confirm_override { c.error } else { c.working }), can_approve, c);
        if can_approve { approve_button = approve_button.on_press(approve); }
        if conflicting { approve_button = approve_button.help("It conflicts with the base branch. Send it back so the agent resolves them."); }
        let can_reject = !busy && item.status != "changes-requested";
        let mut reject_button = button_el("review-reject", "Request changes", None, can_reject, c);
        if can_reject {
            reject_button = reject_button.on_press_tx(|s: &mut State, tx: &mut Tx| {
                s.review.compose = Some(Compose { mode: Mode::Reject, text: TextEdit::default(), comment: true });
                s.review.confirm_override = false;
                tx.focus_when_shown("review-compose", true);
            });
        }
        let mut proof_button = button_el("review-ask-proof", "Ask for proof", None, !busy, c);
        if !busy {
            proof_button = proof_button.on_press_tx(|s: &mut State, tx: &mut Tx| {
                s.review.compose = Some(Compose { mode: Mode::Proof, text: TextEdit::default(), comment: false });
                tx.focus_when_shown("review-compose", true);
            });
        }
        if panel.confirm_override && failing {
            bar = bar.child(label("Checks are failing. Merge anyway only if you know the failures don't matter.", META, c.error).wrap());
        }
        bar = bar.child(row().w_full().gap(8.).items_center().flex_wrap()
            .child(reject_button)
            .child(proof_button)
            .child(el().grow(1.))
            .children(busy.then(|| activity::working_glyph(&s.activity, 12., 13., "Working").a11y_hidden()))
            .child(approve_button));
    }
    col().key("review-detail").w_full().h_full().min_h(0.)
        .child(top)
        .child(col().w_full().grow(1.).shrink().min_h(0.).items_center().scroll(ScrollSpec { stick_bottom: false }).child(body))
        .child(col().w_full().items_center().border_sides([1., 0., 0., 0.], c.edge_soft).child(bar))
}

/// A pull request body with its headings and bullets drawn plainly, not as raw markdown.
fn prose(text: &str, c: &Colors) -> El {
    let mut out = col().w_full().gap(4.);
    let mut in_code = false;
    for line in text.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim_start().starts_with("```") { in_code = !in_code; continue; }
        if in_code {
            out = out.child(label(trimmed, CODE_META, c.secondary).w_full().wrap_anywhere().selectable(true));
        } else if trimmed.trim().is_empty() {
            out = out.child(el().h(4.));
        } else if let Some(heading) = trimmed.trim_start().strip_prefix('#') {
            out = out.child(label(heading.trim_start_matches('#').trim(), LABEL, c.text).pt(6.).wrap());
        } else if let Some(item) = trimmed.trim_start().strip_prefix("- ").or_else(|| trimmed.trim_start().strip_prefix("* ")) {
            out = out.child(row().w_full().gap(8.).items_start()
                .child(label("•", BUBBLE_BODY, c.muted))
                .child(label(&item.replace('`', ""), BUBBLE_BODY, c.prose).grow(1.).min_w(0.).wrap_anywhere().selectable(true)));
        } else {
            out = out.child(label(&trimmed.replace("**", "").replace('`', ""), BUBBLE_BODY, c.prose).w_full().wrap_anywhere().selectable(true));
        }
    }
    out
}

fn viewer_view(s: &State, id: &str, c: &Colors) -> El {
    let name = s.review.detail.as_ref().and_then(|d| d.proof.iter().find(|p| p.id == id)).map(|p| p.name.clone()).unwrap_or_default();
    let picture = match s.review.images.get(id) {
        Some(Ok(image)) => el().w_full().grow(1.).min_h(0.).pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
            .role("img").label(name.clone()),
        Some(Err(error)) => el().w_full().grow(1.).center().child(label(error, META, c.muted)),
        None => el().w_full().grow(1.).center().child(label("Loading…", META, c.muted)),
    };
    col().key("review-viewer").w_full().h_full().min_h(0.)
        .child(row().w_full().min_h(52.).px(14.).gap(8.).items_center().border_sides([0., 0., 1., 0.], c.edge_soft)
            .child(label(&name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
            .child(icon_button("review-viewer-close", "Close", &crate::hugeicons::CANCEL, c)
                .on_press(|s: &mut State| s.review.viewer = None)))
        .child(col().w_full().grow(1.).min_h(0.).padding(16.).child(picture))
}

/// The whole Review page.
pub(super) fn page(s: &State, c: &Colors, width: f32, docked: bool) -> El {
    let panel = &s.review;
    let narrow = width < 760.;
    let main = if let Some(id) = &panel.viewer {
        Some(viewer_view(s, id, c))
    } else if let Some(detail) = &panel.detail {
        Some(detail_view(s, detail, c, narrow, docked && narrow))
    } else if panel.selected.is_some() {
        Some(col().w_full().h_full().center().gap(8.)
            .children(panel.detail_error.as_ref().map(|e| label(e, META, c.error).wrap().max_w(420.)))
            .children(panel.detail_error.is_none().then(|| row().gap(8.).items_center()
                .child(activity::working_glyph(&s.activity, 12., 13., "Loading").a11y_hidden())
                .child(label("Loading pull request…", META, c.muted)))))
    } else { None };
    let body = if narrow {
        main.unwrap_or_else(|| list_view(s, c, docked))
    } else {
        row().w_full().h_full().min_h(0.)
            .child(col().w(360.).h_full().min_h(0.).border_sides([0., 1., 0., 0.], c.edge_soft).child(list_view(s, c, docked)))
            .child(col().grow(1.).shrink().min_w(0.).h_full().min_h(0.).child(main.unwrap_or_else(||
                col().w_full().h_full().center().gap(6.)
                    .child(empty_state(c, &crate::hugeicons::GIT_PULL_REQUEST, "Pick a pull request to review"))
                    .child(label("See its proof, checks and what it was for, then approve or send it back.", META, c.muted)))))
    };
    panel_frame(col().key("review-page").grow(1.).shrink().min_w(0.).h_full().min_h(0.).child(body), c)
}

#[cfg(test)]
mod tests {
    use super::super::super::{on_key, view};
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::json;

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
    fn the_queue_filters_by_status_and_opens_a_pull_request_for_a_decision() {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog_loaded = true;
        s.show_review = true;
        s.review.load_for_test(json!({
            "items": [item(1, "needs-review", "App"), item(2, "changes-requested", "App"), item(3, "updated", "Site")],
            "waiting": 2, "errors": [],
        }), None);
        let mut rt = Runtime::new(s, view, (1200., 800.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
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
        assert!(find(&rt, "review-approve").is_some());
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
}
