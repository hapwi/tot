use crate::appearance::ThemeColors;
use rune::{Color, El, Span, TextStyle, col, el, row, text};
use rune_kit::syntax::{Highlight, SyntaxTheme, highlight};

const CODE: TextStyle = TextStyle::new(12., 400.).lh(18.).mono();
const GUTTER: TextStyle = TextStyle::new(11., 400.).lh(18.).mono();

pub(super) fn language(path: &str) -> Option<&str> {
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

pub(super) fn spans(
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
        .map(|(range, paint)| {
            (
                range.start.max(start) - start..range.end.min(end) - start,
                *paint,
            )
        })
        .collect::<Vec<_>>();
    theme.spans(&row, prefix)
}

pub(super) fn code_text(value: &str, spans: Vec<Span>, wrap: bool, fg: Color) -> El {
    let preview = if value.is_empty() { " " } else { value };
    let view = text(preview)
        .font(CODE)
        .color(fg)
        .spans(spans)
        .selectable(true);
    if wrap {
        view.grow(1.).min_w(0.).wrap_anywhere()
    } else {
        view.w_fit().single_line()
    }
}

pub(super) fn gutter(value: String, fg: Color) -> El {
    text(value).font(GUTTER).color(fg)
}

pub(super) fn stack(key: &str, wrap: bool) -> El {
    let list = col().key(key.to_owned()).min_w(0.).selection_group(true);
    if wrap { list.w_full() } else { list.w_fit() }
}

pub fn source<S: 'static>(
    path: &str,
    source: &str,
    wrap: bool,
    anchor: Option<(usize, u64)>,
    c: &ThemeColors,
) -> El {
    const LIMIT: usize = 2000;
    let count = source.split('\n').count();
    let line = anchor.map(|(line, _)| line.clamp(1, count));
    let from = line.filter(|line| *line > LIMIT).map_or(0, |line| {
        (line - LIMIT / 2).min(count.saturating_sub(LIMIT))
    });
    let theme = SyntaxTheme::neutral(c.dark);
    let tokens = highlight(language(path), source);
    let mut stack = stack("file-source-lines", wrap);
    if count > LIMIT {
        stack = stack.child(
            text(format!(
                "Showing lines {}–{} of {count}",
                from + 1,
                (from + LIMIT).min(count)
            ))
            .font(GUTTER)
            .color(c.muted),
        );
    }
    let mut offset = 0;
    for (idx, raw) in source.split('\n').enumerate().take(from + LIMIT) {
        let start = offset;
        offset += raw.len() + 1;
        if idx < from {
            continue;
        }
        let value = raw.strip_suffix('\r').unwrap_or(raw);
        let number = idx + 1;
        let highlighted = line == Some(number);
        let mut entry = row()
            .gap(10.)
            .px(6.)
            .child(
                el().w(44.)
                    .child(text(format!("{number:>4}")).font(GUTTER).color(c.muted)),
            )
            .child(code_text(
                value,
                spans(&theme, &tokens, start, value.len(), 0),
                wrap,
                c.text,
            ));
        if wrap {
            entry = entry.w_full();
        }
        if highlighted && let Some((_, request)) = anchor {
            let key = format!("file-source-anchor-{request}");
            entry = entry
                .fill(c.action.alpha(0.16))
                .key(&key)
                .on_mount(move |_: &mut S, tx| {
                    tx.scroll_center_in_instant("file-viewer-body", key.clone())
                });
        } else {
            entry = entry.key(format!("file-source-line-{number}"));
        }
        stack = stack.child(entry);
    }
    stack
}

/// Preserve add/delete backgrounds while highlighting the language of the hunk
/// on each side. Never feed diff markers to the language lexer.
pub fn diff(path: &str, patch: &str, wrap: bool, key: &str, c: &ThemeColors) -> El {
    let mut old = String::new();
    let mut new = String::new();
    let mut in_hunk = false;
    let rows: Vec<_> = patch
        .lines()
        .take(3000)
        .map(|line| {
            let marker = line.as_bytes().first().copied();
            let mut side = None;
            if line.starts_with("@@") {
                in_hunk = true;
            } else if in_hunk {
                match marker {
                    Some(b'-') => {
                        side = Some((false, old.len()));
                        old.push_str(&line[1..]);
                        old.push('\n');
                    }
                    Some(b'+') => {
                        side = Some((true, new.len()));
                        new.push_str(&line[1..]);
                        new.push('\n');
                    }
                    Some(b' ') => {
                        side = Some((true, new.len()));
                        for buffer in [&mut old, &mut new] {
                            buffer.push_str(&line[1..]);
                            buffer.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            (line, side)
        })
        .collect();
    let lang = language(path);
    let previous = highlight(lang, &old);
    let current = highlight(lang, &new);
    let theme = SyntaxTheme::neutral(c.dark);
    let mut body = stack(key, wrap).padding(6.);
    for (line, side) in rows {
        let (fg, bg) = match side {
            Some(_) if line.starts_with('+') => {
                (c.status("Finished"), c.status("Finished").alpha(0.1))
            }
            Some(_) if line.starts_with('-') => (c.error, c.error.alpha(0.1)),
            _ if line.starts_with("@@") => (c.action, c.search),
            _ => (c.text, Color::TRANSPARENT),
        };
        let colors = side
            .map(|(new, start)| {
                spans(
                    &theme,
                    if new { &current } else { &previous },
                    start,
                    line.len() - 1,
                    1,
                )
            })
            .unwrap_or_default();
        let entry = row()
            .fill(bg)
            .px(6.)
            .child(code_text(line, colors, wrap, fg));
        body = body.child(if wrap { entry.w_full() } else { entry });
    }
    body
}
