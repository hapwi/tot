use super::Colors;
use crate::transcript::{MergedPullRequest, Message};
use pulldown_cmark::{Event, LinkType, Parser, Tag};
use rune::{Color, LinkPaint, Span};
use rune_kit::Markdown;
use std::{borrow::Cow, rc::Rc};

const GITHUB: &str = "https://github.com/";

struct PullRequest<'a> {
    repository: &'a str,
    number: u64,
}

impl PullRequest<'_> {
    fn label(&self) -> String {
        format!("{} #{}", self.repository, self.number)
    }

    fn matches(&self, proof: &MergedPullRequest) -> bool {
        self.number == proof.number && self.repository.eq_ignore_ascii_case(&proof.repository)
    }
}

fn exact_github_pull(url: &str) -> Option<PullRequest<'_>> {
    if !url.get(..GITHUB.len())?.eq_ignore_ascii_case(GITHUB) {
        return None;
    }
    let (repository, number) = url[GITHUB.len()..].rsplit_once("/pull/")?;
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
    Some(PullRequest { repository, number: number.parse().ok()? })
}

pub(super) fn verified_urls(message: &Message) -> impl Iterator<Item = &str> {
    message.merged_pull_requests.iter().filter_map(|pr| {
        (message.role == "notification" && exact_github_pull(&pr.url)?.matches(pr))
            .then_some(pr.url.as_str())
    })
}

pub(super) fn contains_github(body: &str) -> bool {
    body.contains("://")
        && body.as_bytes().windows(GITHUB.len()).any(|s| s.eq_ignore_ascii_case(GITHUB.as_bytes()))
}

pub(super) fn merged_tone(c: &Colors) -> Color {
    rune::color::hex(if c.dark { "#b58cff" } else { "#6e3aaf" }).unwrap_or(c.prose)
}

fn has_proof(url: &str, verified: &[String]) -> bool {
    verified.iter().any(|candidate| candidate.eq_ignore_ascii_case(url))
}

pub(super) fn decorate(markdown: Markdown, c: &Colors, verified: &[&str]) -> Markdown {
    let verified: Rc<[String]> = verified.iter().map(|url| (*url).to_owned()).collect();
    let proof_for_help = verified.clone();
    let merged = merged_tone(c);
    let neutral = if c.dark { rune::color::hex("#a6a6b0").unwrap_or(c.secondary) } else { c.secondary };
    let wash = if c.dark { Color::WHITE } else { Color::BLACK };
    markdown
        .link_style(move |url| {
            exact_github_pull(url)?;
            let is_merged = has_proof(url, &verified);
            let (ink, fill) = if is_merged { (merged, merged) } else { (neutral, wash) };
            Some((
                Span::new(0, 0).color(ink).weight(500.)
                    .bg(fill.alpha(if is_merged { 0.11 } else { 0.05 }), 3.)
                    .underline(ink.alpha(0.36)),
                LinkPaint::new().bg(fill.alpha(if is_merged { 0.19 } else { 0.10 })).underline(ink),
            ))
        })
        .link_help(move |url| {
            let pr = exact_github_pull(url)?;
            let kind = if has_proof(url, &proof_for_help) { "Merged pull request" } else { "Pull request" };
            Some(format!("{kind} · {}", pr.label()))
        })
}

// Only replace labels that are literal addresses. Do not reserialize Markdown, rewrite an
// authored title, or touch an incomplete live reply. The original body remains available to copy.
pub(super) fn compact_labels(body: &str) -> Cow<'_, str> {
    let mut out = String::new();
    let mut cursor = 0;
    for (event, range) in Parser::new_ext(body, pulldown_cmark::Options::ENABLE_TABLES).into_offset_iter() {
        let Event::Start(Tag::Link { dest_url, link_type, .. }) = event else { continue };
        let Some(pr) = exact_github_pull(&dest_url) else { continue };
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
    fn pr_reference_requires_an_exact_github_repository_and_number() {
        assert_eq!(exact_github_pull("HTTPS://GitHub.com/Example/tot-demo/pull/23").unwrap().label(), "Example/tot-demo #23");
        assert_eq!(exact_github_pull("https://github.com/example/pull/pull/23").unwrap().label(), "example/pull #23");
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
            assert!(exact_github_pull(path).is_none(), "{path}");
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
