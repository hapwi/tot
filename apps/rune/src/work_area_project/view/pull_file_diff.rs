use std::ops::Range;

use rune::{Align, Color};
use rune_kit::syntax::SyntaxTheme;

use super::{
    BODY, Cursor, El, META, ScrollSpec, TAB, ThemeColors, WorkAreaState, button, chip, col, para,
    row, state_message, txt,
};
use crate::work_area_project::{
    code,
    models::PullRequestFile,
    patch::{LINE_BYTES, LineKind, PAGE_ROWS, Review, ReviewIssue, ReviewRow},
    state::{DiffView, PullRequestState},
};

pub(super) fn view<S: 'static>(
    tab_id: u64,
    path: &str,
    file: Option<&PullRequestFile>,
    pull: &PullRequestState,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let Some(patches) = pull.current_patches() else {
        return state_message("pull-file-loading", "Loading changes…", c.muted);
    };
    let file_patch = patches.file(path);
    let Some(patch) = file_patch.or_else(|| patches.full()) else {
        return state_message(
            "pull-file-limited",
            "There’s no patch for this file.",
            c.muted,
        );
    };
    let raw = pull.diff_view != DiffView::Review;
    let full = file_patch.is_none() || pull.diff_view == DiffView::RawPr;
    let raw_label = if file_patch.is_none() {
        "Raw PR diff"
    } else {
        "Raw diff"
    };
    let next_view = match (raw, file_patch.is_none()) {
        (true, _) => DiffView::Review,
        (false, true) => DiffView::RawPr,
        (false, false) => DiffView::RawFile,
    };
    let mut toolbar = row()
        .w_full()
        .flex_wrap()
        .px(10.)
        .py(4.)
        .gap(6.)
        .child(chip(
            "pull-file-wrap",
            if pull.wrap_diff {
                "Wrap: On"
            } else {
                "Wrap: Off"
            },
            pull.wrap_diff,
            c,
            move |s: &mut S| get_mut(s).toggle_pull_diff_wrap(tab_id),
        ))
        .child(chip(
            "pull-file-mode",
            if raw { "Code changes" } else { raw_label },
            raw,
            c,
            move |s: &mut S| get_mut(s).set_pull_diff_view(tab_id, next_view),
        ));

    if !raw && !full && patches.has_unmapped {
        toolbar = toolbar.child(chip(
            "pull-file-pr-raw",
            "Raw PR diff",
            false,
            c,
            move |s: &mut S| get_mut(s).set_pull_diff_view(tab_id, DiffView::RawPr),
        ));
    }
    let patch = if full {
        patches.full().unwrap_or(patch)
    } else {
        patch
    };
    if raw {
        let text = patch.text();
        let label = if full {
            "Copy raw PR diff"
        } else {
            "Copy raw diff"
        };
        toolbar = toolbar.child(
            row()
                .key("pull-file-copy")
                .h(26.)
                .px(9.)
                .items_center()
                .radius(7.)
                .role("button")
                .label(label)
                .focusable(true)
                .cursor(Cursor::Pointer)
                .hover_fill(c.hover)
                .on_press_tx(move |_: &mut S, tx| tx.copy(text.as_str().to_owned()))
                .child(txt(label, TAB, c.secondary)),
        );
    }
    let mut body = col().w_full().grow(1.).min_h(0.).min_w(0.).child(toolbar);
    if !raw && full {
        return body.child(state_message(
            "pull-file-limited",
            "No patch could be matched to this file. Raw PR diff shows all available changes.",
            c.muted,
        ));
    }

    let wrap = pull.wrap_diff;
    let (content, page, pages) = if raw {
        let pages = patch.raw_pages();
        let page = pull.diff_page.min(pages.len() - 1);
        let value = &patch.raw()[pages[page].clone()];
        let mut lines = code::stack("pull-file-raw", wrap).padding(8.);
        // Use the parser's byte ranges only for a matched file. A full patch
        // may contain unrelated languages, headers and binary data.
        let mut offset = pages[page].start;
        let source = !full && code::source_file(path);
        let rows = if source { patch.review().rows.as_slice() } else { &[] };
        let mut ranges = rows.iter().filter_map(move |row| match row {
            ReviewRow::Code { text, .. } if text.start > offset => Some(text.start),
            _ => None,
        }).peekable();
        for raw_line in value.split_inclusive('\n') {
            let line = raw_line.trim_end_matches(['\r', '\n']);
            let ink = if ranges.next_if_eq(&(offset + 1)).is_some() {
                code::Ink::Geist { dark: c.dark, prefix: 1 }
            } else {
                code::Ink::Plain
            };
            lines = lines.child(code::code_text(line, ink, wrap, c.text));
            offset += raw_line.len();
        }
        let note = if full {
            "Patch received for the entire pull request. Copy preserves it exactly."
        } else {
            "Patch received for this file. Copy preserves it exactly."
        };
        body = body.child(para(note, META, c.secondary).px(12.).py(4.));
        (lines, page, pages.len())
    } else {
        let review = patch.review();
        let pages = review.rows.len().div_ceil(PAGE_ROWS).max(1);
        let page = pull.diff_page.min(pages - 1);
        let start = page * PAGE_ROWS;
        let rows = &review.rows[start..(start + PAGE_ROWS).min(review.rows.len())];
        let gutter = gutter_width(review);
        if !review.summaries.is_empty() {
            body = body.child(
                para(review.summaries.join(" · "), BODY, c.text)
                    .px(12.)
                    .py(4.),
            );
        }
        if let Some(note) = review_note(review, file) {
            body = body.child(para(note, META, c.secondary).px(12.).py(4.));
        }
        if review.binary || rows.is_empty() {
            return body;
        }
        if rows.iter().any(|row| match row {
            ReviewRow::Code { text, .. } => text.len() > LINE_BYTES,
            ReviewRow::Hunk { heading, .. } => heading.len() > LINE_BYTES,
            _ => false,
        }) {
            body = body.child(
                para(
                    "Long lines are shortened here. Use Raw diff to see the full text.",
                    META,
                    c.secondary,
                )
                .px(12.)
                .py(4.),
            );
        }
        body = body.child(
            row()
                .w_full()
                .px(10.)
                .py(4.)
                .gap(4.)
                .items_center()
                .border_sides([1., 0., 1., 0.], c.edge_soft)
                .child(column_label("Before", gutter, c))
                .child(column_label("After", gutter, c))
                .child(
                    txt(
                        if pull.reviewable() { "Select a line number to leave a comment." }
                        else { "Before only is removed. After only is added." },
                        META,
                        c.secondary,
                    )
                    .px(8.)
                    .grow(1.)
                    .min_w(0.)
                    .wrap(),
                ),
        );
        let preceding_hunk = review.rows[..start]
            .iter()
            .rev()
            .find(|row| matches!(row, ReviewRow::Hunk { .. }));
        (
            review_lines(path, patch.raw(), rows, preceding_hunk, wrap, c, |number, side| {
                let label = line_number(number, gutter, c);
                let Some(line) = number.filter(|_| pull.reviewable()) else { return label };
                let annotated = pull.review.notes.iter().any(|n| n.path == path && n.side == side && n.line == line);
                let help = format!("{} {side} line {line}", if annotated { "Edit comment on" } else { "Comment on" });
                let button = row().key(format!("review-{side}-{line}")).w(gutter).role("button")
                    .focusable(true).label(&help).help(help).hover_fill(c.hover).cursor(Cursor::Pointer)
                    .on_press_tx(move |s: &mut S, tx| {
                        get_mut(s).add_review_note(tab_id, side, line);
                        tx.focus_when_shown("review-note", true);
                    }).press_on_return().child(label);
                if annotated { button.fill(c.action.alpha(0.2)) } else { button }
            }),
            page,
            pages,
        )
    };
    if pages > 1 {
        body = body.child(
            row()
                .w_full()
                .flex_wrap()
                .gap(6.)
                .px(10.)
                .py(4.)
                .items_center()
                .child(button(
                    "pull-diff-prev-page",
                    "Previous page",
                    page > 0,
                    false,
                    c,
                    move |s: &mut S| get_mut(s).set_pull_diff_page(tab_id, page.saturating_sub(1)),
                ))
                .child(txt(
                    format!("Page {} of {pages}", page + 1),
                    META,
                    c.secondary,
                ))
                .child(button(
                    "pull-diff-next-page",
                    "Next page",
                    page + 1 < pages,
                    false,
                    c,
                    move |s: &mut S| get_mut(s).set_pull_diff_page(tab_id, page + 1),
                )),
        );
    }
    let view = col()
        .key(format!(
            "pull-diff-scroll/{path}/{:?}/{page}",
            pull.diff_view
        ))
        .w_full()
        .grow(1.)
        .min_h(0.)
        .min_w(0.);
    let view = if wrap {
        view.scroll(ScrollSpec::default())
    } else {
        view.scroll_xy()
    };
    body.child(view.child(content))
}

fn review_note(review: &Review, file: Option<&PullRequestFile>) -> Option<&'static str> {
    if review.binary {
        return Some("Binary file. There are no text lines to compare.");
    }
    match review.issue {
        Some(ReviewIssue::Incomplete) => {
            Some("This patch ends unexpectedly. Use Raw diff to inspect the available changes.")
        }
        Some(ReviewIssue::Unsupported) => {
            Some("Some of this patch can’t be displayed as code. Use Raw diff to inspect it.")
        }
        Some(ReviewIssue::PreviewLimit) => Some(
            "Only the start of this large patch is shown here. Use Raw diff to review the rest.",
        ),
        None if file.is_some_and(|f| {
            f.additions != review.additions || f.deletions != review.deletions
        }) =>
        {
            Some("Line totals don’t match the file summary. Some changes may be missing.")
        }
        None if review.rows.is_empty() => Some("No text lines changed."),
        None => None,
    }
}

fn gutter_width(review: &Review) -> f32 {
    let biggest = review
        .rows
        .iter()
        .filter_map(|row| match row {
            ReviewRow::Hunk { before, after, .. } => Some(before.end.max(after.end)),
            _ => None,
        })
        .max()
        .unwrap_or(0);
    (biggest.to_string().len() as f32 * 7. + 8.).max(44.)
}

fn column_label(label: &str, width: f32, c: &ThemeColors) -> El {
    txt(label, META, c.secondary).align(Align::End).w(width)
}

fn line_number(number: Option<usize>, width: f32, c: &ThemeColors) -> El {
    code::gutter(
        number.map_or_else(String::new, |n| n.to_string()),
        c.secondary,
    )
    .align(Align::End)
    .w(width)
    .single_line()
    .a11y_hidden()
}

fn hunk_heading(hunk: &ReviewRow, raw: &str, continued: bool, c: &ThemeColors) -> Option<El> {
    let ReviewRow::Hunk {
        before,
        after,
        heading,
    } = hunk
    else {
        return None;
    };
    let suffix = if continued { " (continued)" } else { "" };
    let title = format!(
        "Before {}  ·  After {}{suffix}",
        range_label(before),
        range_label(after)
    );
    let mut section = col()
        .px(12.)
        .py(5.)
        .gap(1.)
        .fill(c.search)
        .border_sides([1., 0., 1., 0.], c.edge_soft)
        .child(para(title, TAB, c.text));
    if !heading.is_empty() {
        section = section.child(
            txt(shorten(&raw[heading.clone()]), META, c.secondary)
                .w_full()
                .min_w(0.)
                .wrap_anywhere(),
        );
    }
    Some(section)
}

fn range_label(range: &Range<usize>) -> String {
    match range.len() {
        0 => "none".into(),
        1 => range.start.to_string(),
        _ => format!("{}–{}", range.start, range.end - 1),
    }
}

fn review_lines(
    path: &str,
    raw: &str,
    rows: &[ReviewRow],
    preceding_hunk: Option<&ReviewRow>,
    wrap: bool,
    c: &ThemeColors,
    number: impl Fn(Option<usize>, &'static str) -> El,
) -> El {
    let mut lines = code::stack("pull-file-diff", wrap);
    if !matches!(rows.first(), Some(ReviewRow::Hunk { .. }))
        && let Some(section) = preceding_hunk.and_then(|hunk| hunk_heading(hunk, raw, true, c))
    {
        lines = lines.child(section);
    }
    let mut start = 0;
    while start < rows.len() {
        if let Some(section) = hunk_heading(&rows[start], raw, false, c) {
            lines = lines.child(section);
            start += 1;
        }
        let hunk = start;
        while start < rows.len() && !matches!(rows[start], ReviewRow::Hunk { .. }) {
            start += 1;
        }
        let section = &rows[hunk..start];
        let mut old = String::new();
        let mut new = String::new();
        let offsets: Vec<_> = section
            .iter()
            .map(|r| {
                let ReviewRow::Code { kind, text } = r else {
                    return 0;
                };
                let value = shorten(&raw[text.clone()]);
                let offset = match kind {
                    LineKind::Removed(_) => old.len(),
                    _ => new.len(),
                };
                if !matches!(kind, LineKind::Added(_)) {
                    old.push_str(value);
                    old.push('\n');
                }
                if !matches!(kind, LineKind::Removed(_)) {
                    new.push_str(value);
                    new.push('\n');
                }
                offset
            })
            .collect();
        let previous = code::Syntax::new(path, &old);
        let current = code::Syntax::new(path, &new);
        let theme = SyntaxTheme::neutral(c.dark);
        for (r, offset) in section.iter().zip(offsets) {
            if let ReviewRow::Code { kind, text } = r {
                let value = shorten(&raw[text.clone()]);
                let tokens = if matches!(kind, LineKind::Removed(_)) {
                    &previous
                } else {
                    &current
                };
                let ink = tokens.line(&theme, offset, value.len(), 0, c.dark);
                lines = lines.child(change_line(*kind, value, ink, wrap, c, &number));
            } else {
                lines = lines.child(
                    para("No newline at end of file", META, c.secondary)
                        .px(12.)
                        .py(3.),
                );
            }
        }
    }
    lines
}

fn shorten(line: &str) -> &str {
    &line[..line.floor_char_boundary(line.len().min(LINE_BYTES))]
}

fn change_line(
    kind: LineKind,
    value: &str,
    ink: code::Ink,
    wrap: bool,
    c: &ThemeColors,
    number: impl Fn(Option<usize>, &'static str) -> El,
) -> El {
    let (before, after, accent, label) = match kind {
        LineKind::Context { before, after } => (
            Some(before),
            Some(after),
            None,
            format!("Unchanged. Before line {before}, after line {after}."),
        ),
        LineKind::Added(after) => (
            None,
            Some(after),
            Some(c.working),
            format!("Added. After line {after}."),
        ),
        LineKind::Removed(before) => (
            Some(before),
            None,
            Some(c.error),
            format!("Removed. Before line {before}."),
        ),
    };
    let mut entry = row()
        .px(8.)
        .gap(4.)
        .items_start()
        .role("group")
        .label(label)
        .child(number(before, "old"))
        .child(number(after, "new"))
        .child(code::code_text(value, ink, wrap, c.text));
    entry = entry
        .fill(accent.map_or(Color::TRANSPARENT, |color| color.alpha(0.12)))
        .border_sides([0., 0., 0., 2.], accent.unwrap_or(Color::TRANSPARENT));
    if wrap { entry.w_full() } else { entry }
}
