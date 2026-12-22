use crate::appearance::ThemeColors;
use rune::{Color, El, Span, TextStyle, col, el, row, text};
use rune_kit::syntax::{Highlight, SyntaxTheme, highlight};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};

const CODE: TextStyle = TextStyle::new(12., 400.).lh(18.).mono();
const GUTTER: TextStyle = TextStyle::new(11., 400.).lh(18.).mono();

pub(crate) fn geist(dark: bool) -> rune::Family {
    rune::Family::Named(if dark { "Geist Mono HighlightDark, OpenMono" } else { "Geist Mono Highlight, OpenMono" })
}

pub(super) fn source_file(path: &str) -> bool {
    language(path).is_some_and(|lang| !matches!(lang, "md" | "markdown" | "diff" | "patch") && rune_kit::syntax::known(lang))
}

pub(crate) fn worker_diff(view: El, paths: &str, source: &str, dark: bool) -> El {
    use super::patch::{Review, ReviewRow};
    if paths.lines().count() != 1 || !source_file(paths) {
        return view;
    }
    // Worker details can be a unified patch or the replacement source alone.
    if !source.lines().any(|line| line.starts_with("@@")) {
        return view.font(CODE.family(geist(dark)));
    }
    let review = Review::parse(source);
    view.span_families(review.rows.into_iter().filter_map(|row| match row {
        ReviewRow::Code { text, .. } if !text.is_empty() => Some((text, geist(dark))),
        _ => None,
    }))
}

fn language(path: &str) -> Option<&str> {
    if path.ends_with("Dockerfile") {
        return Some("dockerfile");
    }
    let (_, ext) = path.rsplit_once('.')?;
    Some(match ext {
        "mjs" | "cjs" | "jsx" => "javascript",
        "mts" | "cts" => "typescript",
        "mdown" => "markdown",
        _ => ext,
    })
}

pub(super) enum Syntax {
    Geist,
    Tokens(Rc<[Highlight]>),
}

impl Syntax {
    pub(super) fn new(path: &str, source: &str) -> Self {
        if source_file(path) && source.lines().all(|line| line.len() <= super::patch::LINE_BYTES) {
            Self::Geist
        } else {
            Self::Tokens(highlight(language(path), source))
        }
    }

    pub(super) fn line(&self, theme: &SyntaxTheme, start: usize, len: usize, prefix: usize, dark: bool) -> Ink {
        match self {
            Self::Geist => Ink::Geist { dark, prefix },
            Self::Tokens(tokens) => Ink::Spans(spans(theme, tokens, start, len, prefix)),
        }
    }
}

#[derive(Default)]
pub(super) enum Ink {
    #[default]
    Plain,
    Geist { dark: bool, prefix: usize },
    Spans(Vec<Span>),
}

fn spans(
    theme: &SyntaxTheme,
    tokens: &[Highlight],
    start: usize,
    len: usize,
    prefix: usize,
) -> Vec<Span> {
    let end = start + len;
    let first = tokens.partition_point(|(range, _)| range.end <= start);
    let row = tokens[first..]
        .iter()
        .take_while(|(range, _)| range.start < end)
        .map(|(range, paint)| (range.start.max(start) - start..range.end.min(end) - start, *paint))
        .collect::<Vec<_>>();
    theme.spans(&row, prefix)
}

pub(super) fn code_text(value: &str, ink: Ink, wrap: bool, fg: Color) -> El {
    let preview = if value.is_empty() { " " } else { value };
    let view = text(preview).font(CODE).color(fg).selectable(true);
    let view = match ink {
        Ink::Geist { dark, prefix: 0 } => view.font(TextStyle::new(13., 400.).lh(18.).family(geist(dark))),
        // Preserve the patch marker's color and keep the original line intact for copying.
        Ink::Geist { dark, prefix } if value.len() > prefix => view
            .font(TextStyle::new(13., 400.).lh(18.).mono())
            .span_family(prefix..value.len(), geist(dark)),
        Ink::Spans(spans) => view.spans(spans),
        _ => view,
    };
    if wrap { view.grow(1.).min_w(0.).wrap_anywhere() } else { view.w_fit().single_line() }
}

pub(super) fn gutter(value: String, fg: Color) -> El {
    text(value).font(GUTTER).color(fg)
}

pub(super) fn stack(key: &str, wrap: bool) -> El {
    let list = col().key(key.to_owned()).min_w(0.).selection_group(true);
    if wrap { list.w_full() } else { list.w_fit() }
}

#[derive(Default)]
pub(crate) struct Find {
    pub open: bool,
    pub query: rune::TextEdit,
    pub matches: Vec<usize>,
    pub index: usize,
    // The visible rows own the index. Searching can reuse it without pinning large files in background tabs.
    document: RefCell<Weak<Document>>,
}

impl Find {
    pub fn update(&mut self, text: &str, diff: bool) {
        self.matches.clear();
        self.index = 0;
        let query = self.query.text.to_lowercase();
        if query.is_empty() {
            return;
        }
        if !diff && let Some(number) = query.strip_prefix(':').and_then(|s| s.parse::<usize>().ok()) {
            if number > 0 && text.split('\n').nth(number - 1).is_some() {
                self.matches.push(number);
            }
            return;
        }
        for (i, line) in text.to_lowercase().split('\n').enumerate() {
            if line.contains(&query) {
                self.matches.push(i + 1);
            }
        }
    }

    pub fn current(&self) -> Option<usize> {
        self.open.then(|| self.matches.get(self.index).copied()).flatten()
    }

    pub fn reveal(&mut self, diff: bool, step: isize, tx: &mut rune::Tx) {
        if self.matches.is_empty() {
            return;
        }
        self.index = (self.index as isize + step).rem_euclid(self.matches.len() as isize) as usize;
        let scope = if diff { "diff-viewer-body" } else { "file-viewer-body" };
        tx.scroll_center_in_instant(scope, line_key(diff, self.matches[self.index]));
    }
}

fn line_key(diff: bool, number: usize) -> String {
    if diff { format!("diff-line-{number}") } else { format!("file-source-line-{number}") }
}

struct Line {
    range: std::ops::Range<usize>,
    before: Option<usize>,
    after: Option<usize>,
    token: Option<(bool, usize)>,
}

struct Document {
    path: String,
    content: String,
    diff: bool,
    lines: Vec<Line>,
    previous: Syntax,
    current: Syntax,
}

impl Document {
    fn new(path: &str, content: &str, diff: bool) -> Self {
        let mut old = String::new();
        let mut new = String::new();
        let mut hunk = None;
        let mut offset = 0;
        let mut lines = Vec::new();
        for (i, raw) in content.split('\n').enumerate() {
            let value = raw.strip_suffix('\r').unwrap_or(raw);
            let mut line =
                Line { range: offset..offset + value.len(), before: None, after: None, token: None };
            if !diff {
                line.after = Some(i + 1);
                line.token = Some((true, offset));
            } else if value.starts_with("@@") {
                hunk = super::patch::hunk_header(value).map(|(a, b, _)| (a, b));
            } else if let Some((before, after)) = &mut hunk {
                if value.starts_with(['-', ' ']) {
                    line.before = before.next();
                    line.token = Some((false, old.len()));
                    old.push_str(&value[1..]);
                    old.push('\n');
                }
                if value.starts_with(['+', ' ']) {
                    line.after = after.next();
                    line.token = Some((true, new.len()));
                    new.push_str(&value[1..]);
                    new.push('\n');
                }
            }
            offset += raw.len() + 1;
            lines.push(line);
        }
        let previous = Syntax::new(path, &old);
        let current = Syntax::new(path, if diff { &new } else { content });
        Self { path: path.to_owned(), content: content.to_owned(), diff, lines, previous, current }
    }
}

/// Build the index and syntax spans once per revision. Only visible rows create text elements.
pub(crate) fn viewer<S: 'static>(
    tab_id: u64,
    project: &crate::work_area::ProjectTab,
    path: &str,
    content: &str,
    diff: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut crate::work_area::WorkAreaState,
) -> El {
    let wrap = project.wrap_lines;
    let anchor = if diff { None } else { project.extra.document.line };
    let restore = project.file_position.get()[1] > 0.;
    let selected = if diff { project.diff_find.current() } else { project.file_find.current() };
    let key = if diff { "change-diff-lines" } else { "file-source-lines" };
    let color = |v: Color| [v.r, v.g, v.b, v.a].map(f32::to_bits);
    let palette = [c.text, c.muted, c.action, c.error, c.search, c.status("Finished"), c.hover].map(color);
    let version = (
        tab_id,
        path,
        content,
        wrap,
        anchor,
        selected,
        c.dark,
        palette,
        &project.target,
        &project.project_title,
    );
    rune::memo::memo(key, version, || {
        let search = if diff { &project.diff_find } else { &project.file_find };
        let doc = search
            .document
            .borrow()
            .upgrade()
            .filter(|d| d.content == content && d.path == path && d.diff == diff)
            .unwrap_or_else(|| Rc::new(Document::new(path, content, diff)));
        search.document.replace(Rc::downgrade(&doc));
        let theme = SyntaxTheme::neutral(c.dark);
        let c = *c;
        let project_name = project.project_title.clone();
        let target = project.target.clone();
        let anchor = anchor.map(|(n, id)| (n.clamp(1, doc.lines.len()), id));
        let mut body = stack(key, wrap)
            .growth(rune::GrowthSpec::default())
            .virtual_rows(
                doc.lines.len(),
                18.,
                move |_: &S, i| line_key(diff, i + 1).into(),
                move |_: &S, i| {
                    let line = &doc.lines[i];
                    let path = &doc.path;
                    let value = &doc.content[line.range.clone()];
                    let prefix = usize::from(diff);
                    let colors = line
                        .token
                        .map(|(new, start)| {
                            let syntax = if new { &doc.current } else { &doc.previous };
                            syntax.line(&theme, start, value.len() - prefix, prefix, c.dark)
                        })
                        .unwrap_or_default();
                    let (fg, bg) = if selected.or(anchor.map(|a| a.0)) == Some(i + 1) {
                        (c.text, c.action.alpha(0.2))
                    } else if diff && value.starts_with("@@") {
                        (c.action, c.search)
                    } else if diff && line.token.is_some() && value.starts_with('+') {
                        (c.status("Finished"), c.status("Finished").alpha(0.1))
                    } else if diff && line.token.is_some() && value.starts_with('-') {
                        (c.error, c.error.alpha(0.1))
                    } else {
                        (c.text, Color::TRANSPARENT)
                    };
                    let mut entry = row().fill(bg).gap(6.).px(4.);
                    for (number, side) in
                        [(line.before, "before"), (line.after, if diff { "after" } else { "source" })]
                    {
                        if !diff && side == "before" {
                            continue;
                        }
                        let width = if diff { 38. } else { 46. };
                        let Some(number) = number else {
                            entry = entry.child(el().w(width));
                            continue;
                        };
                        let location = format!("{path}:{number}");
                        let suffix =
                            if side == "source" { String::new() } else { format!(" ({side} change)") };
                        let reference = format!("`{location}`{suffix} in {project_name} [{target}]");
                        entry = entry.child(
                            gutter(number.to_string(), c.muted)
                                .align(rune::Align::End)
                                .w(width)
                                .h(18.)
                                .radius(4.)
                                .key(format!("code-reference-{side}-{number}"))
                                .role("button")
                                .label(format!("Reference {location}{suffix} in message"))
                                .help("Reference line in message")
                                .cursor(rune::Cursor::Pointer)
                                .hover_fill(c.hover)
                                .on_press(move |s: &mut S| get_mut(s).reference(reference.clone())),
                        );
                    }
                    let mut code = if diff && matches!(colors, Ink::Geist { .. }) {
                        code_text(value, colors, wrap, c.text).spans(vec![Span::new(0, 1).color(fg)])
                    } else {
                        code_text(value, colors, wrap, fg)
                    };
                    if let Some((number, id)) = anchor
                        && number == i + 1
                    {
                        code = code.key(format!("file-source-anchor-{id}"));
                    }
                    entry = entry.child(code);
                    if wrap { entry.w_full() } else { entry }
                },
            )
            .virtual_rows_version(diff)
            .virtual_overscan(0.5, 0.5);
        if let Some((number, _)) = anchor
            && !restore
        {
            body = body.on_mount(move |_: &mut S, tx| {
                tx.scroll_center_in_instant("file-viewer-body", line_key(false, number));
            });
        }
        body
    })
}
