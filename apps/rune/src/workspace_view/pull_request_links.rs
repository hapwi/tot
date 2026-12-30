use crate::work_area_project::view::status_color;
use super::{Colors, META, Page, State, glyph, icons, label};
use crate::transcript::{MergedPullRequest, Message};
use pulldown_cmark::{Event, LinkType, Parser, Tag};
use rune::{Color, El, LinkPaint, Span, col, row};
use rune_kit::Markdown;
use rune_kit::markdown::{Block, Inline, parse_cached};
use serde::Deserialize;
use std::{borrow::Cow, rc::Rc, time::Instant};

const GITHUB: &str = "https://github.com/";
const SOURCE: &str = "https://source.tanstack.com/";

struct PullRequest<'a> {
    host: &'static str,
    repository: &'a str,
    number: u64,
}

impl PullRequest<'_> {
    fn label(&self) -> String {
        format!("{} #{}", self.repository, self.number)
    }

    fn matches(&self, proof: &MergedPullRequest) -> bool {
        self.host == "github.com" && self.number == proof.number && self.repository.eq_ignore_ascii_case(&proof.repository)
    }
}

fn exact_pull(url: &str) -> Option<PullRequest<'_>> {
    let (host, path) = if url.get(..GITHUB.len())?.eq_ignore_ascii_case(GITHUB) {
        ("github.com", &url[GITHUB.len()..])
    } else if url.get(..SOURCE.len())?.eq_ignore_ascii_case(SOURCE) {
        let path = &url[SOURCE.len()..];
        ("source.tanstack.com", path.strip_prefix('@').unwrap_or(path))
    } else {
        return None;
    };
    let (repository, number) = path.rsplit_once("/pull/")?;
    let (owner, repo) = repository.split_once('/')?;
    let slug = |part: &str| {
        !matches!(part, "" | "." | "..")
            && part.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    };
    if !slug(owner) || !slug(repo) || number.starts_with('0')
        || !number.bytes().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some(PullRequest { host, repository, number: number.parse().ok()? })
}

pub(crate) fn source_link(url: &str, repository: &str, number: u64) -> bool {
    exact_pull(url).is_some_and(|pr| pr.host == "source.tanstack.com" && pr.number == number
        && pr.repository.eq_ignore_ascii_case(repository))
}

/// Only an explicit click can trigger a read. Resolve through a registered project,
/// never a host or checkout supplied by the message.
pub(crate) fn open(s: &mut State, url: &str) -> bool {
    let Some(pr) = exact_pull(url) else { return false };
    let source = pr.host == "source.tanstack.com";
    if source && !s.review.source_detail() { return false; }
    let current = match &s.page {
        Page::Project(id) | Page::Worker { project: id, .. } => s.catalog.project_bots.iter()
            .find(|bot| &bot.id == id).and_then(|bot| bot.project_id.as_deref()),
        _ => None,
    };
    let mut matching = s.review.chat_pr_snapshot().into_iter().flat_map(|(_, rows)| rows)
        .filter(|row| row.host.eq_ignore_ascii_case(pr.host)
            && row.repository.eq_ignore_ascii_case(pr.repository) && row.observed_at > 0)
        .map(|row| row.project_id.as_str());
    let project = match matching.next() {
        Some(id) if matching.all(|other| other == id) => id,
        _ if source => return false,
        _ => match current { Some(id) => id, None => return false },
    };
    let Some(bot) = s.catalog.project_bots.iter().find(|bot| bot.project_id.as_deref() == Some(project))
        else { return false };
    let (id, name) = (project.to_owned(), bot.name.clone());
    s.show_project_pulls(&id, &name, Some((pr.host, pr.repository, pr.number)));
    true
}

pub(super) fn verified_urls(message: &Message) -> impl Iterator<Item = &str> {
    message.merged_pull_requests.iter().filter_map(|pr| {
        (message.role == "notification" && exact_pull(&pr.url)?.matches(pr))
            .then_some(pr.url.as_str())
    })
}

pub(super) fn contains_pull_host(body: &str) -> bool {
    body.contains("://") && [GITHUB, SOURCE].iter().any(|prefix|
        body.as_bytes().windows(prefix.len()).any(|s| s.eq_ignore_ascii_case(prefix.as_bytes())))
}

pub(super) fn merged_tone(c: &Colors) -> Color {
    status_color("merged", c)
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Observation {
    pub project_id: String,
    pub host: String,
    pub repository: String,
    pub number: u64,
    pub url: String,
    pub state: String,
    pub is_draft: bool,
    pub observed_at: u64,
    #[serde(default)]
    pub checks_failing: bool,
    #[serde(default)]
    pub failed_checks: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Lifecycle { Open, Draft, Merged, Closed }

impl Lifecycle {
    fn help(self) -> &'static str {
        match self {
            Self::Open => "Open pull request",
            Self::Draft => "Draft pull request",
            Self::Merged => "Merged pull request",
            Self::Closed => "Closed pull request",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Status {
    lifecycle: Lifecycle,
    checks_failing: bool,
    failed_checks: Option<u32>,
}

impl Observation {
    fn status(&self) -> Option<Status> {
        let lifecycle = match self.state.as_str() {
            "open" if self.is_draft => Lifecycle::Draft,
            "open" => Lifecycle::Open,
            "merged" => Lifecycle::Merged,
            "closed" => Lifecycle::Closed,
            _ => return None,
        };
        let live = matches!(lifecycle, Lifecycle::Open | Lifecycle::Draft);
        let failed_checks = self.failed_checks.filter(|n| live && *n > 0);
        Some(Status { lifecycle, checks_failing: live && (self.checks_failing || failed_checks.is_some()), failed_checks })
    }
}

#[derive(Clone, Copy, Hash)]
enum Scope<'a> { Main, Project(&'a str) }

/// Read-only view of the already-polled Review snapshot, never a request driven by message text.
#[derive(Clone, Copy, Default)]
pub(super) struct LiveRefs<'a> {
    draft_rows: &'a [&'a str],
    snapshot: Option<(Scope<'a>, Instant, &'a [Observation])>,
}

impl<'a> LiveRefs<'a> {
    pub(super) fn for_chat(s: &'a State, draft_rows: &'a [&'a str]) -> Self {
        if s.embedded || !s.catalog_loaded || !s.surfaces.client.scopes().can_read { return Self::default(); }
        let scope = match &s.page {
            Page::Main => Scope::Main,
            Page::Project(id) | Page::Worker { project: id, .. } => {
                let Some(project) = s.catalog.project_bots.iter().find(|channel| &channel.id == id)
                    .and_then(|channel| channel.project_id.as_deref())
                else { return Self::default(); };
                Scope::Project(project)
            }
            _ => return Self::default(),
        };
        Self { draft_rows, snapshot: s.review.chat_pr_snapshot().map(|(at, rows)| (scope, at, rows)) }
    }

    pub(super) fn version(self) -> impl std::hash::Hash + use<'a> {
        self.snapshot.map(|(scope, at, _)| (scope, at, self.draft_rows))
    }

    fn exact(self, url: &str, pr: &PullRequest<'_>) -> Option<Status> {
        let (scope, _, rows) = self.snapshot?;
        let mut found = None;
        for obs in rows.iter().filter(|obs| obs.host.eq_ignore_ascii_case(pr.host)
            && obs.observed_at > 0 && !obs.project_id.is_empty()
            && obs.number == pr.number && obs.repository.eq_ignore_ascii_case(pr.repository)
            && (obs.url.eq_ignore_ascii_case(url) || (pr.host == "source.tanstack.com" && exact_pull(&obs.url)
                .is_some_and(|other| other.host == pr.host && other.number == pr.number && other.repository.eq_ignore_ascii_case(pr.repository))))
            && match scope { Scope::Main => true, Scope::Project(id) => obs.project_id == id })
        {
            let status = obs.status()?;
            if found.is_some_and(|(project, earlier)| project != obs.project_id || earlier != status) {
                return None;
            }
            found = Some((obs.project_id.as_str(), status));
        }
        found.map(|(_, status)| status)
    }
}

#[derive(Clone)]
pub(super) struct LiveStatus {
    draft_in_chat: bool,
    url: String,
    label: String,
    status: Status,
}

/// Walk the same Markdown plan that will render, so URLs typed as code, shown in examples or
/// incomplete links cannot produce a status label. No parallel URL scanner or source rewriting.
pub(super) fn statuses(body: &str, live: LiveRefs<'_>, merged: &[&str]) -> Rc<[LiveStatus]> {
    let Some((_, _, rows)) = live.snapshot else { return Rc::from([]); };
    if rows.is_empty() { return Rc::from([]); }
    let document = parse_cached(body);
    let mut out = Vec::<LiveStatus>::new();
    let mut inspect = |inline: &Inline| {
        for (_, _, url) in &inline.links {
            let Some(pr) = exact_pull(url) else { continue };
            if out.len() >= 64 || merged.iter().any(|candidate| candidate.eq_ignore_ascii_case(url))
                || out.iter().any(|entry| entry.url.eq_ignore_ascii_case(url))
            {
                continue;
            }
            if let Some(status) = live.exact(url, &pr) {
                let draft_in_chat = live.draft_rows.iter().any(|row| row.eq_ignore_ascii_case(url));
                out.push(LiveStatus { url: url.clone(), label: pr.label(), status, draft_in_chat });
            }
        }
    };
    let mut stack: Vec<&Block> = document.iter().rev().collect();
    while let Some(block) = stack.pop() {
        match block {
            Block::Para(inline) | Block::Heading(_, inline) => inspect(inline),
            Block::Quote(inner) => stack.extend(inner.iter().rev()),
            Block::List { items, .. } => stack.extend(items.iter().rev().flat_map(|item| item.iter().rev())),
            Block::Table(table) => table.head.iter().chain(table.rows.iter().flatten()).for_each(&mut inspect),
            _ => {}
        }
    }
    out.into()
}

fn has_proof(url: &str, verified: &[String]) -> bool {
    verified.iter().any(|candidate| candidate.eq_ignore_ascii_case(url))
}

pub(super) fn decorate(markdown: Markdown, c: &Colors, verified: &[&str], live: Rc<[LiveStatus]>) -> Markdown {
    let verified: Rc<[String]> = verified.iter().map(|url| (*url).to_owned()).collect();
    let proof_for_help = verified.clone();
    let live_for_help = live.clone();
    let merged = merged_tone(c);
    let open = status_color("open", c);
    let neutral = status_color("draft", c);
    let closed = status_color("closed", c);
    let bot = if c.dark { rune::color::hex("#B59BFF").unwrap() } else { rune::color::hex("#6941B5").unwrap() };
    let wash = if c.dark { Color::WHITE } else { Color::BLACK };
    let lifecycle = |url: &str, proof: &[String], statuses: &[LiveStatus]| {
        if has_proof(url, proof) { return Some(Lifecycle::Merged); }
        statuses.iter().find(|entry| entry.url.eq_ignore_ascii_case(url)).map(|entry| entry.status.lifecycle)
    };
    markdown
        .link_style(move |url| {
            if url.starts_with("tot-bot:") {
                return Some((Span::new(0, 0).color(bot).weight(500.),
                    LinkPaint::new().bg(bot.alpha(0.12)).underline(bot)));
            }
            exact_pull(url)?;
            let (ink, fill, bg, hover) = match lifecycle(url, &verified, &live) {
                Some(Lifecycle::Merged) => (merged, merged, 0.11, 0.19),
                Some(Lifecycle::Open) => (open, open, 0.11, 0.19),
                Some(Lifecycle::Closed) => (closed, closed, 0.09, 0.15),
                Some(Lifecycle::Draft) => (neutral, wash, 0.09, 0.15),
                _ => (neutral, wash, 0.05, 0.10),
            };
            Some((
                Span::new(0, 0).color(ink).weight(500.)
                    .bg(fill.alpha(bg), 3.)
                    .underline(ink.alpha(0.36)),
                LinkPaint::new().bg(fill.alpha(hover)).underline(ink),
            ))
        })
        .link_help(move |url| {
            if url.starts_with("tot-bot:") { return Some("Open conversation".into()); }
            let pr = exact_pull(url)?;
            let kind = lifecycle(url, &proof_for_help, &live_for_help).map_or("Pull request", Lifecycle::help);
            let failure = live_for_help.iter().find(|entry| entry.url.eq_ignore_ascii_case(url))
                .filter(|entry| entry.status.checks_failing).map_or(String::new(), |entry| {
                    entry.status.failed_checks.map_or(" · Checks failed".into(), |n| format!(" · Checks failed ({n})"))
                });
            Some(format!("{kind} · {}{failure}", pr.label()))
        })
}

/// The independent CI result and draft label sit below the marked-up text, without changing the
/// text's selection ranges, injecting fake destinations, or adding a redundant tab stop.
pub(super) fn badges(body: El, live: &[LiveStatus], c: &Colors) -> El {
    let mut marks = row().key("pr-statuses").w_full().min_w(0.).gap(5.).flex_wrap();
    let mut shown = false;
    for entry in live {
        let mut add = |name: &str, ink: Color, icon: Option<&'static rune::Icon>| {
            shown = true;
            marks.push_child(row().key(format!("{name}/{}", entry.url)).min_w(0.).max_w(480.).shrink()
                .min_h(22.).px(6.).gap(5.).items_center().radius(5.).fill(ink.alpha(0.10))
                .role("group").label(format!("{name} · {}", entry.label))
                .children(icon.map(|icon| glyph(icon, 12., ink).a11y_hidden()))
                .child(label(name, META, ink))
                .child(label(&entry.label, META, c.secondary).max_lines(1).min_w(0.).shrink()));
        };
        if entry.status.lifecycle == Lifecycle::Draft && !entry.draft_in_chat { add("Draft", c.secondary, None); }
        if entry.status.checks_failing {
            add("Checks failed", c.error, Some(&icons::STATUS_FAILED));
        }
    }
    col().key("pr-reply-content").w_full().min_w(0.).gap(6.).child(body)
        .children(shown.then_some(marks))
}

// Only replace labels that are literal addresses. Do not reserialize Markdown, rewrite an
// authored title, or touch an incomplete live reply. The original body remains available to copy.
pub(super) fn compact_labels(body: &str) -> Cow<'_, str> {
    let mut out = String::new();
    let mut cursor = 0;
    for (event, range) in Parser::new_ext(body, pulldown_cmark::Options::ENABLE_TABLES).into_offset_iter() {
        let Event::Start(Tag::Link { dest_url, link_type, .. }) = event else { continue };
        let Some(pr) = exact_pull(&dest_url) else { continue };
        let Some(raw) = body.get(range.clone()) else { continue };
        if range.start < cursor { continue; }
        if link_type == LinkType::Autolink && raw.strip_prefix('<').and_then(|s| s.strip_suffix('>')) == Some(dest_url.as_ref()) {
            out.push_str(&body[cursor..range.start]);
            out.push_str(&format!("[{}]({raw})", pr.label().replace('_', "\\_")));
            cursor = range.end;
        } else if link_type == LinkType::Inline
            && raw.strip_prefix('[').and_then(|s| s.strip_prefix(dest_url.as_ref()))
                .is_some_and(|s| s.starts_with("]("))
        {
            out.push_str(&body[cursor..range.start + 1]);
            out.push_str(&pr.label().replace('_', "\\_"));
            cursor = range.start + 1 + dest_url.len();
        }
    }
    if cursor == 0 { return Cow::Borrowed(body); }
    out.push_str(&body[cursor..]);
    Cow::Owned(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_links_keep_their_own_status_when_github_has_the_same_number() {
        let source = "https://source.tanstack.com/@acme/demo/pull/1";
        let github = "https://github.com/acme/demo/pull/1";
        let rows: Vec<Observation> = serde_json::from_value(serde_json::json!([
            {"host":"github.com","projectId":"demo","repository":"acme/demo","number":1,
             "url":github,"state":"merged","isDraft":false,"observedAt":1},
            {"host":"source.tanstack.com","projectId":"demo","repository":"acme/demo","number":1,
             "url":source,"state":"open","isDraft":false,"observedAt":1}
        ])).unwrap();
        let live = LiveRefs { draft_rows: &[], snapshot: Some((Scope::Main, Instant::now(), &rows)) };
        let body = format!("[Source]({source}) [GitHub]({github})");
        let refs = statuses(&body, live, &[]);
        assert_eq!(refs[0].status.lifecycle, Lifecycle::Open);
        assert_eq!(refs[1].status.lifecycle, Lifecycle::Merged);
        assert!(source_link(source, "acme/demo", 1));
        assert!(!source_link(github, "acme/demo", 1));
        assert!(!source_link("https://source.tanstack.com.attacker.example/@acme/demo/pull/1", "acme/demo", 1));
        assert!(!source_link(source, "acme/mirror", 1));
        let plain = "https://source.tanstack.com/acme/demo/pull/1";
        assert_eq!(live.exact(plain, &exact_pull(plain).unwrap()).unwrap().lifecycle, Lifecycle::Open);
    }

    #[test]
    fn pr_reference_requires_an_exact_github_repository_and_number() {
        assert_eq!(exact_pull("HTTPS://GitHub.com/Example/tot-demo/pull/23").unwrap().label(), "Example/tot-demo #23");
        assert_eq!(exact_pull("https://github.com/example/pull/pull/23").unwrap().label(), "example/pull #23");
        for path in [
            "https://github.com.evil.example/example/tot/pull/23",
            "https://github.com@evil.example/example/tot/pull/23",
            "https://someone@github.com/example/tot/pull/23",
            "https://github.com:443/example/tot/pull/23",
            "http://github.com/example/tot/pull/23",
            "https://github.com/example/tot/pull/23/files",
            "https://github.com/example/tot/pull/23#note",
            "https://github.com/example/tot/pull/23?x=y",
            "https://github.com/example/tot/pull/023",
            "https://github.com/example/tot/pull/0",
            "https://github.com/example/tot/pull/+23",
            "https://github.com/example/tot/pull/",
        ] {
            assert!(exact_pull(path).is_none(), "{path}");
        }
    }

    #[test]
    fn address_labels_shorten_without_changing_intentional_labels_or_code() {
        let url = "https://github.com/example/tot/pull/23";
        let source = format!("**[{url}]({url} \"title\")**, <{url}>, [{url} notes]({url}), [{url}](https://example.org), `<{url}>`\n\n```md\n<{url}>\n```");
        let expected = format!("**[example/tot #23]({url} \"title\")**, [example/tot #23](<{url}>), [{url} notes]({url}), [{url}](https://example.org), `<{url}>`\n\n```md\n<{url}>\n```");
        assert_eq!(compact_labels(&source), expected);
        assert_eq!(compact_labels("<https://github.com/example/_notes_/pull/23>"), r"[example/\_notes\_ #23](<https://github.com/example/_notes_/pull/23>)");
        assert!(matches!(compact_labels(&format!("See {url} or [résumé]({url}).")), Cow::Borrowed(_)));
    }
}
