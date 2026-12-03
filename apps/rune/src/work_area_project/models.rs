//! Host payloads for the Work area's project views (Brief, Pull requests, project changes and
//! live dev pages) and the pure rules the views share with Tot's web Work area.

use serde::Deserialize;

/// `GET /api/workbench/brief`: what Tot knows about a project. Reading it never starts work.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub direction: Vec<BriefFact>,
    #[serde(default)]
    pub commitments: Vec<BriefFact>,
    #[serde(default)]
    pub goals: Vec<BriefGoal>,
    #[serde(default)]
    pub suggestions: Vec<String>,
    #[serde(default)]
    pub recent: Vec<BriefNote>,
    #[serde(default)]
    pub outputs: Vec<BriefOutput>,
    #[serde(default)]
    pub usage: BriefUsage,
}

impl Brief {
    /// Nothing recorded yet: the view offers to set direction with Tot instead.
    pub fn is_empty(&self) -> bool {
        self.direction.is_empty()
            && self.goals.is_empty()
            && self.recent.is_empty()
            && self.commitments.is_empty()
            && self.outputs.is_empty()
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefFact {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub from_user: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefGoal {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub next: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefNote {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefOutput {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TokenTotals {
    #[serde(default)]
    pub turns: u64,
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefUsage {
    #[serde(default)]
    pub last7_days: TokenTotals,
    #[serde(default)]
    pub all_time: TokenTotals,
    #[serde(default)]
    pub threads: u64,
}

pub fn stage_label(stage: &str) -> &str {
    match stage {
        "planned" => "Planned",
        "preparing" => "Preparing",
        "accepted" => "Accepted",
        "running" => "In progress",
        "blocked" => "Blocked",
        "local-review" => "Ready for review",
        other => other,
    }
}

pub fn note_label(kind: &str) -> &str {
    match kind {
        "result" => "Finished",
        "unfinished" => "Left open",
        "observation" => "Worker noted",
        other => other,
    }
}

/// `1.2M`, `34k` or the plain count, as the web brief shows token totals.
pub fn compact_tokens(value: u64) -> String {
    if value >= 1_000_000 {
        format!("{:.1}M", value as f64 / 1e6)
    } else if value >= 1_000 {
        format!("{}k", (value as f64 / 1e3).round() as u64)
    } else {
        value.to_string()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PullRequestFilter {
    #[default]
    Open,
    Merged,
    Closed,
    All,
}

impl PullRequestFilter {
    pub const ALL: [PullRequestFilter; 4] = [Self::Open, Self::Merged, Self::Closed, Self::All];
    pub fn wire(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Merged => "merged",
            Self::Closed => "closed",
            Self::All => "all",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::Merged => "Merged",
            Self::Closed => "Closed",
            Self::All => "All",
        }
    }
}

/// Rows per page, as the web list asks for.
pub const PULL_REQUEST_PAGE: u32 = 30;

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub bot: bool,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChecksSummary {
    #[serde(default)]
    pub total: u32,
    #[serde(default)]
    pub passed: u32,
    #[serde(default)]
    pub failed: u32,
    #[serde(default)]
    pub pending: u32,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestSummary {
    pub number: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    /// `open`, `draft`, `merged` or `closed`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub author: Option<Person>,
    #[serde(default)]
    pub head_branch: String,
    #[serde(default)]
    pub base_branch: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub merged_at: Option<String>,
    #[serde(default)]
    pub closed_at: Option<String>,
    #[serde(default)]
    pub additions: u64,
    #[serde(default)]
    pub deletions: u64,
    /// `approved`, `changes-requested`, `review-required` or none.
    #[serde(default)]
    pub review: Option<String>,
    #[serde(default)]
    pub checks: ChecksSummary,
    #[serde(default)]
    pub labels: Vec<Label>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestList {
    #[serde(default)]
    pub repository: String,
    #[serde(default)]
    pub pull_requests: Vec<PullRequestSummary>,
    #[serde(default)]
    pub has_more: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub workflow: Option<String>,
    /// `success`, `failure`, `pending`, `skipped` or `neutral`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestFile {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub additions: u64,
    #[serde(default)]
    pub deletions: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestCommit {
    #[serde(default)]
    pub sha: String,
    #[serde(default)]
    pub headline: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TimelineEntry {
    Comment {
        #[serde(default)]
        id: String,
        #[serde(default)]
        author: Option<Person>,
        #[serde(default)]
        body: String,
        #[serde(default)]
        at: String,
    },
    Review {
        #[serde(default)]
        id: String,
        #[serde(default)]
        author: Option<Person>,
        #[serde(default)]
        body: String,
        #[serde(default)]
        at: String,
        #[serde(default)]
        state: String,
    },
    Commit {
        #[serde(default)]
        id: String,
        #[serde(default)]
        author: Option<String>,
        #[serde(default)]
        headline: String,
        #[serde(default)]
        at: String,
    },
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestDetail {
    #[serde(flatten)]
    pub summary: PullRequestSummary,
    #[serde(default)]
    pub repository: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub head_sha: String,
    #[serde(default)]
    pub changed_files: u64,
    #[serde(default)]
    pub files: Vec<PullRequestFile>,
    #[serde(default)]
    pub check_runs: Vec<Check>,
    #[serde(default)]
    pub commits: Vec<PullRequestCommit>,
    #[serde(default)]
    pub timeline: Vec<TimelineEntry>,
    /// `mergeable`, `conflicting` or `unknown`.
    #[serde(default)]
    pub mergeable: String,
    #[serde(default)]
    pub can_write: bool,
    /// `squash`, `merge` and/or `rebase`, as the repository allows.
    #[serde(default)]
    pub merge_methods: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct PatchResponse {
    #[serde(default)]
    pub patch: String,
}

/// The changes a user can make to a pull request from Tot, sent to
/// `POST /api/workbench/github/pull-request/action` (scope `work:manage`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PullRequestAction {
    Comment(String),
    Approve(String),
    RequestChanges(String),
    Merge { method: String, head_sha: String },
    Ready,
    Draft,
    Close,
    Reopen,
}

impl PullRequestAction {
    /// The busy label's key, as the web view tracks it.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Comment(_) => "comment",
            Self::Approve(_) => "approve",
            Self::RequestChanges(_) => "request-changes",
            Self::Merge { .. } => "merge",
            Self::Ready => "ready",
            Self::Draft => "draft",
            Self::Close => "close",
            Self::Reopen => "reopen",
        }
    }

    /// The request body after `projectId` and `number`. Comments and change requests need
    /// text; merges name the exact head commit on screen. The host checks both again.
    pub fn body(&self) -> Result<serde_json::Value, String> {
        use serde_json::json;
        Ok(match self {
            Self::Comment(body) if body.trim().is_empty() => {
                return Err("Write a comment first.".into());
            }
            Self::RequestChanges(body) if body.trim().is_empty() => {
                return Err("Explain what needs to change.".into());
            }
            Self::Comment(body) => json!({ "action": "comment", "body": body }),
            Self::Approve(body) => json!({ "action": "approve", "body": body }),
            Self::RequestChanges(body) => json!({ "action": "request-changes", "body": body }),
            Self::Merge { method, head_sha } => {
                if !matches!(method.as_str(), "squash" | "merge" | "rebase") {
                    return Err("Choose a merge method.".into());
                }
                if head_sha.len() != 40 || !head_sha.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Reload the pull request before merging.".into());
                }
                json!({ "action": "merge", "method": method, "headSha": head_sha })
            }
            Self::Ready => json!({ "action": "ready" }),
            Self::Draft => json!({ "action": "draft" }),
            Self::Close => json!({ "action": "close" }),
            Self::Reopen => json!({ "action": "reopen" }),
        })
    }
}

pub fn merge_method_label(method: &str) -> &str {
    match method {
        "squash" => "Squash and merge",
        "merge" => "Create a merge commit",
        "rebase" => "Rebase and merge",
        other => other,
    }
}

pub fn status_label(status: &str) -> &str {
    match status {
        "open" => "Open",
        "draft" => "Draft",
        "merged" => "Merged",
        "closed" => "Closed",
        other => other,
    }
}

pub fn review_label(review: Option<&str>) -> Option<&'static str> {
    match review? {
        "approved" => Some("Approved"),
        "changes-requested" => Some("Changes requested"),
        "review-required" => Some("Review required"),
        _ => None,
    }
}

/// The overall check state shown beside a pull request, or none without checks.
pub fn checks_status(checks: &ChecksSummary) -> Option<&'static str> {
    if checks.total == 0 {
        None
    } else if checks.failed > 0 {
        Some("failure")
    } else if checks.pending > 0 {
        Some("pending")
    } else {
        Some("success")
    }
}

pub fn checks_text(checks: &ChecksSummary) -> String {
    if checks.total == 0 {
        "No checks".into()
    } else if checks.failed > 0 {
        format!("{} of {} checks failed", checks.failed, checks.total)
    } else if checks.pending > 0 {
        format!("{} of {} checks running", checks.pending, checks.total)
    } else {
        format!("All {} checks passed", checks.total)
    }
}

/// Failures first, then running, neutral, skipped and passed checks.
pub fn sorted_checks(checks: &[Check]) -> Vec<&Check> {
    let order = |status: &str| match status {
        "failure" => 0,
        "pending" => 1,
        "neutral" => 2,
        "skipped" => 3,
        _ => 4,
    };
    let mut sorted: Vec<&Check> = checks.iter().collect();
    sorted.sort_by_key(|check| order(&check.status));
    sorted
}

/// `merged 2h ago`, `closed 3d ago` or `updated 5m ago`.
pub fn list_when(pr: &PullRequestSummary, now: i64) -> String {
    match (pr.status.as_str(), &pr.merged_at, &pr.closed_at) {
        ("merged", Some(at), _) => format!("merged {}", relative_time(at, now)),
        ("closed", _, Some(at)) => format!("closed {}", relative_time(at, now)),
        _ => format!("updated {}", relative_time(&pr.updated_at, now)),
    }
}

/// Whether the pull request can still change: open or draft.
pub fn is_live(pr: &PullRequestDetail) -> bool {
    matches!(pr.summary.status.as_str(), "open" | "draft")
}

/// The merge box's three readiness rows: review, checks and conflicts. `Some(true)` passed,
/// `Some(false)` blocks, `None` is still unknown or not required.
pub fn merge_rows(pr: &PullRequestDetail) -> [(Option<bool>, String); 3] {
    let review = match pr.summary.review.as_deref() {
        Some("approved") => (Some(true), "Changes approved".to_owned()),
        Some("changes-requested") => (Some(false), "Changes requested".to_owned()),
        Some("review-required") => (None, "Review required".to_owned()),
        _ => (None, "No review required".to_owned()),
    };
    let checks = (
        match checks_status(&pr.summary.checks) {
            Some("success") => Some(true),
            Some("failure") => Some(false),
            _ => None,
        },
        checks_text(&pr.summary.checks),
    );
    let conflicts = match pr.mergeable.as_str() {
        "conflicting" => (Some(false), "This branch has conflicts".to_owned()),
        "mergeable" => (Some(true), "No conflicts with the base branch".to_owned()),
        _ => (None, "Checking for conflicts…".to_owned()),
    };
    [review, checks, conflicts]
}

/// Merging is unavailable for drafts, conflicting branches and repositories without methods.
pub fn merge_blocked(pr: &PullRequestDetail) -> bool {
    pr.summary.status == "draft" || pr.mergeable == "conflicting" || pr.merge_methods.is_empty()
}

/// Splits a multi-file unified diff into one patch per file, keyed by its `b/` path.
pub fn split_patch(patch: &str) -> Vec<(String, String)> {
    let mut parts: Vec<(String, String)> = Vec::new();
    for line in patch.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            let header = line.trim_end();
            let path = header
                .rsplit_once(" b/")
                .map(|(_, path)| path.to_owned())
                .unwrap_or_else(|| header.to_owned());
            parts.push((path, String::new()));
        }
        if let Some((_, text)) = parts.last_mut() {
            text.push_str(line);
        }
    }
    parts
}
/// `GET /api/workbench/live-pages`: dev servers that project terminals report.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LivePage {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub project_id: Option<String>,
}

/// The project's dev links as the web header names them: one page reads "Open dev preview".
pub fn dev_links(pages: &[LivePage], project_id: &str) -> Vec<(String, String)> {
    let mine: Vec<&LivePage> = pages
        .iter()
        .filter(|page| page.project_id.as_deref() == Some(project_id))
        .filter(|page| page.url.starts_with("http://") || page.url.starts_with("https://"))
        .collect();
    let single = mine.len() == 1;
    mine.into_iter()
        .map(|page| {
            let name = if single || page.name.trim().is_empty() {
                "Open dev preview".to_owned()
            } else {
                page.name.clone()
            };
            (name, page.url.clone())
        })
        .collect()
}

/// Seconds since the Unix epoch for an RFC 3339 timestamp (`2026-12-02T14:31:57.123Z` or with
/// an offset), or `None` when it is not one.
pub fn parse_timestamp(value: &str) -> Option<i64> {
    let value = value.trim();
    let num = |s: &str| s.parse::<i64>().ok();
    if value.len() < 19 || !value.is_char_boundary(19) {
        return None;
    }
    let (date, rest) = value.split_at(10);
    let mut date = date.split('-');
    let (y, m, d) = (num(date.next()?)?, num(date.next()?)?, num(date.next()?)?);
    let rest = rest.strip_prefix(['T', 't', ' '])?;
    let (h, mi, s) = (num(&rest[0..2])?, num(&rest[3..5])?, num(&rest[6..8])?);
    let mut tail = &rest[8..];
    if let Some(fraction) = tail.strip_prefix('.') {
        tail = fraction.trim_start_matches(|c: char| c.is_ascii_digit());
    }
    let offset = match tail {
        "" | "Z" | "z" => 0,
        zone if zone.len() == 6 => {
            let sign = match &zone[..1] {
                "+" => 1,
                "-" => -1,
                _ => return None,
            };
            sign * (num(&zone[1..3])? * 3600 + num(&zone[4..6])? * 60)
        }
        _ => return None,
    };
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 60 {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + s - offset)
}

pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// `just now`, `5m ago`, `3h ago`, `2d ago`, `4mo ago` or `1y ago`; the raw text when unreadable.
pub fn relative_time(value: &str, now: i64) -> String {
    let Some(at) = parse_timestamp(value) else {
        return value.to_owned();
    };
    let seconds = (now - at).max(0);
    match seconds {
        0..60 => "just now".into(),
        60..3_600 => format!("{}m ago", seconds / 60),
        3_600..86_400 => format!("{}h ago", seconds / 3_600),
        86_400..2_592_000 => format!("{}d ago", seconds / 86_400),
        2_592_000..31_536_000 => format!("{}mo ago", seconds / 2_592_000),
        _ => format!("{}y ago", seconds / 31_536_000),
    }
}

/// A file path split into its folder (muted) and name, as the web lists show it.
pub fn split_path(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(slash) => (&path[..=slash], &path[slash + 1..]),
        None => ("", path),
    }
}

/// Keeps a branch's distinguishing end: `feature/very-long-…-name-tail`.
pub fn middle_truncate(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max || max < 8 {
        return text.to_owned();
    }
    let tail = 12.min(max / 2);
    let head = max - tail - 1;
    let start: String = chars[..head].iter().collect();
    let end: String = chars[chars.len() - tail..].iter().collect();
    format!("{start}…{end}")
}
