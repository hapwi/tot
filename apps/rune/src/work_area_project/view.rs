//! Rune views for the project tools that match Tot 0.79's web Work area: Brief, Pull requests
//! (list and in-app detail with the user's actions), and dev
//! links. Each view stacks into one column in a narrow window.

use super::avatars::{PullAvatars, login_source, person_source};
use super::models::{
    self, Brief, Person, PullRequestAction, PullRequestDetail, PullRequestFile, PullRequestFilter,
    PullRequestSummary, TimelineEntry, checks_status, checks_text, merge_blocked, merge_method_label,
    merge_rows, note_label, relative_time, review_label, sorted_checks, split_path, stage_label, status_label,
};
use super::state::{PullRequestState, PullRequestTab};

use crate::{
    appearance::ThemeColors,
    work_area::{ProjectTab, WorkAreaState},
};
use std::rc::Rc;
use rune::{Color, Cursor, El, Icon, Image, Key, ScrollSpec, SurfaceFit, TextStyle, col, el, icon, row, text, text_input};

mod pull_file_diff;
mod review;

const TITLE: TextStyle = TextStyle::new(16., 600.).lh(22.);
const SECTION: TextStyle = TextStyle::new(11., 600.).lh(15.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const BODY: TextStyle = TextStyle::new(13., 400.).lh(19.);
const META: TextStyle = TextStyle::new(11.5, 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const TAB: TextStyle = TextStyle::new(12., 500.).lh(16.);
const MONO: TextStyle = TextStyle::new(11., 400.).lh(16.).mono();

const ICON_CHECK: Icon = Icon {
    name: "wap-check",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 8.2L7.2 10L10.8 6.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_CROSS: Icon = Icon {
    name: "wap-cross",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.9 5.9L10.1 10.1M10.1 5.9L5.9 10.1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};
const ICON_COMMIT: Icon = Icon {
    name: "wap-commit",
    view: 16.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3.5"/><path d="M0 8h4.5M11.5 8H16"/></g>"#,
};
const ICON_PENDING: Icon = Icon {
    name: "wap-pending",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2.2"/>"#,
};
const ICON_PULL: Icon = crate::hugeicons::GIT_PULL_REQUEST;
const ICON_MERGE: Icon = crate::hugeicons::GIT_MERGE;
const ICON_REFRESH: Icon = crate::hugeicons::REFRESH;

fn txt(value: impl Into<String>, font: TextStyle, color: Color) -> El {
    text(value.into()).font(font).color(color)
}

fn para(value: impl Into<String>, font: TextStyle, color: Color) -> El {
    txt(value, font, color).wrap().w_full().min_w(0.)
}

fn success(c: &ThemeColors) -> Color {
    c.status("Finished")
}

/// A quiet button; `enabled: false` keeps it visible but inert.
fn button<S: 'static>(
    key: &str,
    label: &str,
    enabled: bool,
    primary: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let (bg, fg) = match (enabled, primary) {
        (false, _) => (c.pill, c.muted),
        (true, true) => (c.action, c.on_action),
        (true, false) => (c.search, c.text),
    };
    let b = row()
        .key(key.to_owned())
        .h(28.)
        .px(10.)
        .gap(6.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .fill(bg)
        .border(
            1.,
            if primary && enabled {
                c.action
            } else {
                c.edge_soft
            },
        )
        .role("button")
        .label(label)
        .disabled(!enabled)
        .child(txt(label, TAB, fg).single_line());
    if enabled {
        b.cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(if primary { c.action_top } else { c.hover })
            .on_press(on_press)
    } else {
        b
    }
}

fn chip<S: 'static>(
    key: &str,
    label: &str,
    selected: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let b = row()
        .key(key.to_owned())
        .h(26.)
        .px(9.)
        .gap(5.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .role("button")
        .label(label)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .on_press(on_press)
        .child(txt(label, TAB, if selected { c.text } else { c.secondary }).single_line());
    if selected {
        b.fill(c.active).border(1., c.edge)
    } else {
        b.hover_fill(c.hover)
    }
}

fn refresh<S: 'static>(
    key: &str,
    label: &str,
    loading: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    toolbar_icon(key, label, &ICON_REFRESH, loading, c, on_press)
}

fn toolbar_icon<S: 'static>(
    key: &str,
    label: &str,
    glyph: &'static Icon,
    active: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    el().key(key.to_owned())
        .size(26., 26.)
        .center()
        .radius(6.)
        .role("button")
        .label(label)
        .help(label.to_owned())
        .cursor(Cursor::Pointer)
        .focusable(true)
        .hover_fill(c.hover)
        .on_press(on_press)
        .child(icon(glyph, 13.).color(if active { c.action } else { c.muted }))
}

fn pill(label: &str, fg: Color, bg: Color) -> El {
    row()
        .h(20.)
        .px(7.)
        .items_center()
        .radius(10.)
        .fill(bg)
        .child(txt(label, BADGE, fg).single_line())
}

fn card(c: &ThemeColors) -> El {
    col()
        .w_full()
        .min_w(0.)
        .radius(10.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
}

fn state_message(key: &str, message: &str, color: Color) -> El {
    el().key(key.to_owned())
        .w_full()
        .padding(16.)
        .child(para(message, BODY, color))
}

fn error_state<S: 'static>(
    key: &str,
    message: &str,
    c: &ThemeColors,
    retry: impl Fn(&mut S) + 'static,
) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .padding(16.)
        .gap(8.)
        .items_start()
        .role("alert")
        .child(para(message, BODY, c.error))
        .child(button(
            &format!("{key}-retry"),
            "Try again",
            true,
            false,
            c,
            retry,
        ))
}

fn section(title: &str, hint: Option<&str>, c: &ThemeColors) -> El {
    let mut head = col()
        .w_full()
        .gap(2.)
        .child(txt(title.to_uppercase(), SECTION, c.muted));
    if let Some(hint) = hint {
        head = head.child(para(hint, META, c.muted));
    }
    head
}

fn initials(login: &str) -> El {
    let name = login.trim_end_matches("[bot]");
    let short: String = name.chars().take(2).collect::<String>().to_uppercase();
    txt(
        if short.is_empty() { "?".into() } else { short },
        BADGE,
        Color::WHITE,
    )
}

fn avatar(login: Option<&str>, image: Option<&Image>, size: f32, c: &ThemeColors) -> El {
    let badge = el().size(size, size)
        .min_w(size)
        .center()
        .radius(size / 2.)
        .fill(c.pill)
        .border(1., c.edge_soft);
    if let Some(image) = image {
        badge.clip_rounded(size / 2.).pixels_fit(image.pixels(), SurfaceFit::Fill)
    } else {
        badge.child(initials(login.unwrap_or("?")).color(c.secondary))
    }
}

pub(crate) fn status_color(status: &str, c: &ThemeColors) -> Color {
    let tone = |dark, light| rune::color::hex(if c.dark { dark } else { light }).unwrap_or(c.text);
    match status {
        "open" => tone("#68cba5", "#17684d"),
        "merged" => tone("#b58cff", "#6e3aaf"),
        "draft" => tone("#a6a6b0", "#656570"),
        "closed" => c.error,
        _ => c.muted,
    }
}

#[test]
fn pull_request_colors_do_not_follow_the_accent() {
    for dark in [true, false] {
        let c = ThemeColors::new(dark);
        assert_eq!(status_color("merged", &c), rune::color::hex(if dark { "#b58cff" } else { "#6e3aaf" }).unwrap());
        assert_ne!(status_color("open", &c), status_color("draft", &c));
        assert_eq!(status_color("closed", &c), c.error);
    }
}

fn status_icon(status: &str, size: f32, c: &ThemeColors) -> El {
    let shape = if status == "merged" {
        &ICON_MERGE
    } else {
        &ICON_PULL
    };
    icon(shape, size).color(status_color(status, c))
}

fn check_icon(status: &str, size: f32, c: &ThemeColors) -> El {
    match status {
        "success" => icon(&ICON_CHECK, size).color(success(c)),
        "failure" => icon(&ICON_CROSS, size).color(c.error),
        "pending" => icon(&ICON_PENDING, size).color(c.waiting),
        _ => icon(&ICON_PENDING, size).color(c.muted),
    }
}

fn review_badge(review: Option<&str>, c: &ThemeColors) -> Option<El> {
    let label = review_label(review)?;
    let fg = match review {
        Some("approved") => success(c),
        Some("changes-requested") => c.error,
        _ => c.waiting,
    };
    Some(pill(label, fg, fg.alpha(0.12)))
}

fn diff_stat(additions: u64, deletions: u64, c: &ThemeColors) -> El {
    row()
        .gap(6.)
        .items_center()
        .child(txt(format!("+{additions}"), MONO, success(c)))
        .child(txt(format!("−{deletions}"), MONO, c.error))
}

fn branch_chip(name: &str, c: &ThemeColors) -> El {
    el().px(6.)
        .py(1.)
        .radius(5.)
        .fill(c.pill)
        .min_w(0.)
        .shrink()
        .help(name.to_owned())
        .child(txt(models::middle_truncate(name, 36), MONO, c.secondary).truncate_middle())
}

fn markdown<S: 'static>(body: &str, c: &ThemeColors, get_mut: fn(&mut S) -> &mut WorkAreaState) -> El {
    let prose = rune_kit::MarkdownStyle::neutral(c.dark);
    rune_kit::Markdown::new(body)
        .autolink(true)
        .selectable(true)
        .on_link(move |s: &mut S, href| get_mut(s).open_web_link(href))
        .render(&prose)
        .w_full()
        .min_w(0.)
}

fn scroll_body(key: &str, max_w: f32, narrow: bool) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .max_w(max_w)
        .px(if narrow { 10. } else { 16. })
        .py(14.)
        .gap(18.)
}

fn scroll(content: El) -> El {
    col()
        .w_full()
        .grow(1.)
        .min_w(0.)
        .min_h(0.)
        .items_center()
        .scroll(ScrollSpec::default())
        .child(content)
}

// ---------------------------------------------------------------------------------------------
// Brief

/// What Tot knows about the project and where it is heading. Reading it never starts work;
/// "Ask Tot" only puts text in the conversation's draft.
pub fn brief_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let extra = &p.extra;
    let Some(brief) = &extra.brief else {
        return match &extra.brief_error {
            Some(error) => error_state("brief-error", error, c, move |s: &mut S| {
                get_mut(s).load_brief(tab_id)
            }),
            None => state_message("brief-loading", "Reading the project brief…", c.muted),
        };
    };
    let title = if brief.title.is_empty() {
        p.project_title.clone()
    } else {
        brief.title.clone()
    };
    let mut body = scroll_body("brief-body", 760., narrow).child(
        row()
            .w_full()
            .gap(10.)
            .items_start()
            .child(
                col()
                    .grow(1.)
                    .min_w(0.)
                    .gap(2.)
                    .child(para(&title, TITLE, c.text))
                    .child(para(
                        "What the project bot remembers.",
                        META,
                        c.muted,
                    )),
            )
            .child(refresh(
                "brief-refresh",
                "Refresh brief",
                extra.brief_loading,
                c,
                move |s: &mut S| get_mut(s).load_brief(tab_id),
            )),
    );
    if let Some(error) = &extra.brief_error {
        body = body.child(para(format!("Couldn’t refresh. {error}"), META, c.error).role("alert"));
    }
    if brief.is_empty() {
        let ask = format!("Let's set the direction for {title}: ");
        body = body.child(
            col()
                .key("brief-empty")
                .w_full()
                .px(18.)
                .py(20.)
                .gap(8.)
                .items_center()
                .radius(12.)
                .border(1., c.edge)
                .child(txt("No brief yet", LABEL, c.secondary))
                .child(button("brief-set-direction", "Set direction with Tot", true, false, c, move |s: &mut S| {
                    get_mut(s).reference(ask.clone())
                })),
        );
    }
    body = brief_sections(body, tab_id, brief, BriefHeader {
            title: &title,
            artifact_loading: extra.artifact_loading.as_deref(),
            artifact_error: extra.artifact_error.as_deref(),
        }, c, narrow, get_mut);
    scroll(body)
}

struct BriefHeader<'a> {
    title: &'a str,
    artifact_loading: Option<&'a str>,
    artifact_error: Option<&'a str>,
}

fn brief_sections<S: 'static>(
    mut body: El,
    tab_id: u64,
    brief: &Brief,
    BriefHeader { title, artifact_loading, artifact_error }: BriefHeader<'_>,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let now = models::now_secs();
    if !brief.suggestions.is_empty() {
        let mut list = col().w_full().gap(6.);
        for (index, suggestion) in brief.suggestions.iter().enumerate() {
            let ask = format!("In {title}: {suggestion}");
            list = list.child(
                row()
                    .key(format!("brief-suggestion-{index}"))
                    .w_full()
                    .px(12.)
                    .py(8.)
                    .gap(10.)
                    .items_center()
                    .radius(8.)
                    .fill(c.card)
                    .border(1., c.edge_soft)
                    .child(para(suggestion, BODY, c.text).grow(1.))
                    .child(button(
                        &format!("brief-ask-{index}"),
                        "Ask Tot",
                        true,
                        false,
                        c,
                        move |s: &mut S| get_mut(s).reference(ask.clone()),
                    )),
            );
        }
        body = body.child(
            col().key("brief-suggested").w_full().gap(8.)
                .child(section(
                    "Suggested next",
                    Some("Nothing starts until you ask."),
                    c,
                ))
                .child(list),
        );
    }
    if !brief.direction.is_empty() {
        let mut list = card(c);
        for (index, fact) in brief.direction.iter().enumerate() {
            let who = if fact.from_user { "You" } else { "Tot" };
            let mut item = row()
                .key(format!("brief-direction-{index}"))
                .w_full()
                .px(12.)
                .py(9.)
                .gap(10.)
                .items_start()
                .child(el().size(6., 6.).mt(7.).radius(3.).fill(if fact.from_user {
                    c.action
                } else {
                    c.muted.alpha(0.5)
                }))
                .child(para(&fact.value, BODY, c.text).grow(1.));
            let when = format!("{who} · {}", relative_time(&fact.updated_at, now));
            item = if narrow {
                col()
                    .w_full()
                    .child(item)
                    .child(txt(when, META, c.muted).pl(28.).pb(8.))
            } else {
                item.child(txt(when, META, c.muted).single_line())
            };
            if index > 0 {
                item = item.border_sides([1., 0., 0., 0.], c.edge_soft);
            }
            list = list.child(item);
        }
        body = body.child(
            col()
                .key("brief-direction")
                .w_full()
                .gap(8.)
                .child(section("Direction and decisions", None, c))
                .child(list),
        );
    }
    if !brief.goals.is_empty() || !brief.commitments.is_empty() {
        let mut list = col().w_full().gap(8.);
        for (index, goal) in brief.goals.iter().enumerate() {
            let (fg, bg) = match goal.stage.as_str() {
                "blocked" => (c.error, c.error.alpha(0.1)),
                "running" => (c.waiting, c.waiting.alpha(0.12)),
                _ => (c.muted, c.pill),
            };
            let mut item = card(c)
                .key(format!("brief-goal-{index}"))
                .px(12.)
                .py(9.)
                .gap(4.)
                .child(
                    row()
                        .w_full()
                        .gap(8.)
                        .items_center()
                        .child(
                            txt(&goal.title, LABEL, c.text)
                                .single_line()
                                .grow(1.)
                                .min_w(0.),
                        )
                        .child(pill(stage_label(&goal.stage), fg, bg)),
                );
            if let Some(next) = goal.next.first() {
                item = item.child(para(format!("Next: {next}"), META, c.muted));
            }
            list = list.child(item);
        }
        for (index, commitment) in brief.commitments.iter().enumerate() {
            list = list.child(
                row()
                    .key(format!("brief-commitment-{index}"))
                    .w_full()
                    .px(12.)
                    .py(9.)
                    .gap(8.)
                    .items_start()
                    .radius(10.)
                    .border(1., c.edge)
                    .child(txt("COMMITTED", BADGE, c.waiting).pt(2.))
                    .child(para(&commitment.value, BODY, c.text).grow(1.)),
            );
        }
        body = body.child(
            col()
                .key("brief-in-progress")
                .w_full()
                .gap(8.)
                .child(section("In progress", None, c))
                .child(list),
        );
    }
    if !brief.recent.is_empty() {
        let mut list = col()
            .w_full()
            .gap(10.)
            .pl(14.)
            .border_sides([0., 0., 0., 1.], c.edge);
        for note in &brief.recent {
            let dot = match note.kind.as_str() {
                "result" => success(c),
                "unfinished" => c.waiting,
                _ => c.muted,
            };
            list = list.child(
                row()
                    .key(format!("brief-note-{}", note.id))
                    .w_full()
                    .gap(8.)
                    .items_start()
                    .child(el().size(8., 8.).mt(5.).radius(4.).fill(dot))
                    .child(
                        col()
                            .grow(1.)
                            .min_w(0.)
                            .gap(1.)
                            .child(txt(
                                format!(
                                    "{} · {}",
                                    note_label(&note.kind),
                                    relative_time(&note.at, now)
                                ),
                                META,
                                c.muted,
                            ))
                            .child(para(&note.text, BODY, c.text).max_lines(4)),
                    ),
            );
        }
        body = body.child(
            col()
                .key("brief-recent")
                .w_full()
                .gap(8.)
                .child(section("Recently", None, c))
                .child(list),
        );
    }
    if !brief.outputs.is_empty() {
        let mut list = col().w_full().gap(6.);
        for output in &brief.outputs {
            let id = output.id.clone();
            let loading = artifact_loading == Some(id.as_str());
            list = list.child(
                row()
                    .key(format!("brief-output-{}", output.id))
                    .w_full()
                    .px(12.)
                    .py(8.)
                    .gap(8.)
                    .items_center()
                    .radius(8.)
                    .fill(c.card)
                    .border(1., c.edge_soft)
                    .hover_fill(c.hover)
                    .cursor(Cursor::Pointer)
                    .focusable(true)
                    .role("button")
                    .label(format!("Open {}", output.title))
                    .on_press(move |s: &mut S| get_mut(s).open_project_artifact(tab_id, &id))
                    .child(
                        txt(&output.title, BODY, c.text)
                            .single_line()
                            .grow(1.)
                            .min_w(0.),
                    )
                    .child(
                        txt(if loading { "Opening…".into() } else { relative_time(&output.created_at, now) },
                            META, c.muted).single_line(),
                    ),
            );
        }
        if let Some(error) = artifact_error {
            list = list.child(para(error, META, c.error).role("alert"));
        }
        body = body.child(
            col()
                .key("brief-library")
                .w_full()
                .gap(8.)
                .child(section(
                    "Library",
                    Some("Pages and visuals Tot made for this project."),
                    c,
                ))
                .child(list),
        );
    }
    if brief.usage.threads > 0 {
        let stat = |label: &str, totals: &models::TokenTotals| {
            card(c)
                .grow(1.)
                .min_w(0.)
                .px(12.)
                .py(9.)
                .gap(1.)
                .child(txt(label, META, c.muted))
                .child(
                    row()
                        .gap(4.)
                        .items_end()
                        .child(txt(
                            models::compact_tokens(totals.input_tokens + totals.output_tokens),
                            TITLE,
                            c.text,
                        ))
                        .child(txt("tokens", META, c.muted).pb(2.)),
                )
                .child(txt(format!("{} turns", totals.turns), META, c.muted))
        };
        let threads = brief.usage.threads;
        body = body.child(
            col().key("brief-usage").w_full().gap(8.)
                .child(section("Usage", None, c))
                .child(
                    row()
                        .w_full()
                        .gap(8.)
                        .child(stat("Last 7 days", &brief.usage.last7_days))
                        .child(stat("All time", &brief.usage.all_time)),
                )
                .child(para(
                    format!(
                        "Tokens Tot observed across {threads} worker {} for this project. Not a bill.",
                        if threads == 1 { "thread" } else { "threads" }
                    ),
                    META,
                    c.muted,
                )),
        );
    }
    body
}

// ---------------------------------------------------------------------------------------------
// Pull requests

/// Tot's own pull request browser: a list that opens each pull request inside the app.
pub fn pull_requests_view<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    supported: bool,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    if !supported {
        return state_message(
            "pulls-limited",
            "Update the Tot host to see project pull requests.",
            c.muted,
        );
    }
    match &p.extra.pull {
        Some(pull) => pull_request_detail(tab_id, pull, &p.extra.avatars, c, narrow, get_mut),
        None => pull_request_list(tab_id, p, c, narrow, get_mut),
    }
}

fn pull_request_list<S: 'static>(
    tab_id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let pulls = &p.extra.pulls;
    let filters = crate::work_area_view::project_tabs("pulls-filters", "Pull request status",
        PullRequestFilter::ALL.map(|f| (f, format!("pulls-filter-{}", f.wire()), f.label().into())), pulls.filter, c,
        move |s: &mut S, filter| get_mut(s).set_pull_request_filter(tab_id, filter));
    let shown = pulls.shown();
    let mut top = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(filters)
        .child(el().grow(1.));
    if let Some(list) = shown
        && !list.repository.is_empty()
    {
        top = top.child(
            txt(&list.repository, META, c.muted)
                .truncate_middle().help(list.repository.clone())
                .shrink()
                .min_w(0.),
        );
    }
    top = top.child(refresh(
        "pulls-refresh",
        "Refresh pull requests",
        pulls.loading,
        c,
        move |s: &mut S| get_mut(s).load_pull_requests(tab_id, false),
    ));
    let mut search = row()
        .key("pulls-search")
        .w_full()
        .h(32.)
        .px(10.)
        .gap(8.)
        .items_center()
        .radius(8.)
        .fill(c.search)
        .border(1., c.edge_soft)
        .child(
            text_input(&pulls.search, BODY)
                .key("pulls-search-input")
                .grow(1.)
                .min_w(0.)
                .single_line()
                .color(c.text)
                .label("Search pull requests")
                .placeholder("Search titles, authors, labels…", c.muted)
                .on_edit(move |s: &mut S| get_mut(s).pull_search_edit(tab_id))
                .on_input_change(move |s: &mut S, _| get_mut(s).pull_request_search_edited(tab_id))
                .on_submit(move |s: &mut S, _| get_mut(s).pull_request_search_edited(tab_id)),
        );
    if !pulls.search.text.is_empty() {
        search = search.child(chip(
            "pulls-search-clear",
            "Clear",
            false,
            c,
            move |s: &mut S| get_mut(s).clear_pull_request_search(tab_id),
        ));
    }
    let header = col()
        .key("pulls-header")
        .w_full()
        .px(10.)
        .py(8.)
        .gap(8.)
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(top)
        .child(search);

    let mut list = col().key("pulls-list").w_full().px(6.).py(6.).gap(1.);
    if let Some(error) = &pulls.error {
        list = list.child(error_state("pulls-error", error, c, move |s: &mut S| {
            get_mut(s).load_pull_requests(tab_id, false)
        }));
    }
    if let Some(found) = shown {
        if found.pull_requests.is_empty() {
            let title = if !pulls.applied_search.is_empty() {
                "No matching pull requests. Try a different search.".to_owned()
            } else if pulls.filter == PullRequestFilter::All {
                "No pull requests".to_owned()
            } else {
                format!("No {} pull requests", pulls.filter.wire())
            };
            list = list.child(state_message("pulls-empty", &title, c.muted));
        } else {
            let now = models::now_secs();
            for pr in &found.pull_requests {
                list = list.child(pull_request_row(tab_id, pr, found, &p.extra.avatars, now, c, narrow, get_mut));
            }
            if found.has_more && pulls.limit < 100 {
                list = list.child(el().w_full().px(6.).py(8.).child(button(
                    "pulls-more",
                    if pulls.loading {
                        "Loading…"
                    } else {
                        "Show more"
                    },
                    !pulls.loading,
                    false,
                    c,
                    move |s: &mut S| get_mut(s).more_pull_requests(tab_id),
                )));
            }
        }
    } else if pulls.error.is_none() {
        list = list.child(state_message(
            "pulls-loading",
            "Loading pull requests…",
            c.muted,
        ));
    }
    col()
        .key("pulls")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(header)
        .child(
            col()
                .w_full()
                .grow(1.)
                .min_h(0.)
                .scroll(ScrollSpec::default())
                .child(list),
        )
}

fn pull_request_row<S: 'static>(
    tab_id: u64,
    pr: &PullRequestSummary,
    list: &models::PullRequestList,
    avatars: &PullAvatars,
    now: i64,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let number = pr.number;
    // Older hosts know how to list Source pulls but cannot open their details.
    let source = (!list.source_detail && crate::workspace_view::pull_request_links::source_link(
        &pr.url, &list.repository, number)).then(|| pr.url.clone());
    let author = pr.author.as_ref().map(|a| a.login.as_str());
    let title_line = row().w_full().gap(6.).items_start().child(
        txt(&pr.title, LABEL, c.text)
            .wrap().max_lines(2)
            .help(pr.title.clone())
            .min_w(0.).shrink(),
    );
    let mut meta = row()
        .w_full()
        .gap(6.)
        .items_center()
        .child(txt(format!("#{number}"), META, c.secondary))
        .child(txt(status_label(&pr.status), BADGE, status_color(&pr.status, c)))
        .child(avatar(author, avatars.get(person_source(pr.author.as_ref(), false)), 16., c))
        .child(txt(author.unwrap_or("unknown"), META, c.secondary).truncate().shrink().min_w(0.))
        .child(txt(models::list_when(pr, now), META, c.muted).truncate().shrink().min_w(0.));
    let mut side = row().gap(6.).items_center().flex_wrap();
    if let Some(status) = checks_status(&pr.checks) {
        side = side.child(check_icon(status, 14., c).help(checks_text(&pr.checks)));
        if status == "failure" {
            side = side.child(txt(format!("{} failed", pr.checks.failed), META, c.error));
        }
    }
    if source.is_none() && !list.source_detail { side = side.child(diff_stat(pr.additions, pr.deletions, c)); }
    meta = meta.child(el().grow(1.)).child(side);
    let mut info = col().grow(1.).shrink().min_w(0.).gap(4.).child(title_line).child(meta);
    if pr.review.is_some() || (!narrow && !pr.labels.is_empty()) {
        let mut badges = row().w_full().flex_wrap().gap(6.).children(review_badge(pr.review.as_deref(), c));
        if !narrow {
            for label in pr.labels.iter().take(2) {
                badges = badges.child(pill(&label.name, c.muted, c.pill));
            }
        }
        info = info.child(badges);
    }
    row()
        .key(format!("pull-{}", pr.number))
        .w_full()
        .px(10.)
        .py(9.)
        .gap(10.)
        .items_start()
        .radius(8.)
        .role("button")
        .press_on_return()
        .label(format!("#{} {}, {}, {}", pr.number, pr.title, status_label(&pr.status), checks_text(&pr.checks)))
        .cursor(Cursor::Pointer)
        .focusable(true)
        .hover_fill(c.hover)
        .on_press(move |s: &mut S| match &source {
            Some(url) => get_mut(s).open_web_link(url),
            None => get_mut(s).open_pull_request(tab_id, number),
        })
        .child(status_icon(&pr.status, 16., c).mt(1.))
        .child(info)
}

fn pull_request_detail<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    avatars: &PullAvatars,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut bar = row()
        .key("pull-bar")
        .w_full()
        .px(8.)
        .py(6.)
        .gap(6.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    if let Some(page) = pull.origin_chat.clone() {
        let back = if page == crate::Page::Main { "← Tot chat" } else { "← Chat" };
        bar = bar
            .child(chip("pull-back", back, false, c, move |s: &mut S| {
                get_mut(s).return_to_chat = Some(page.clone());
            }));
    } else {
        bar = bar.child(chip("pull-back", "← Pull requests", false, c, move |s: &mut S| {
            get_mut(s).close_pull_request(tab_id);
        }));
    }
    bar = bar
        .children(pull.repository.as_ref().map(|repo|
            txt(repo, META, c.muted).truncate_middle().shrink().min_w(0.).help(repo.clone())))
        .child(el().grow(1.))
        .children(pull.origin_chat.as_ref().map(|_| toolbar_icon("pull-list", "Pull requests", &ICON_PULL, false, c, move |s: &mut S| {
            let wa = get_mut(s);
            let Some(project) = wa.project_tab_mut(tab_id) else { return };
            let id = project.project_id.clone();
            let title = project.project_title.clone();
            wa.show_pulls(&id, &title, None);
        })))
        .child(refresh(
            "pull-refresh",
            "Refresh pull request",
            pull.loading,
            c,
            move |s: &mut S| get_mut(s).load_pull_request(tab_id),
        ));
    if let Some(url) = pull
        .detail
        .as_ref()
        .map(|d| d.summary.url.clone())
        .filter(|u| u.starts_with("https://"))
        .or_else(|| pull.repository.as_ref().map(|repo| if pull.source {
            format!("https://source.tanstack.com/@{repo}/pull/{}", pull.number)
        } else {
            format!("https://github.com/{repo}/pull/{}", pull.number)
        }))
    {
        bar = bar.child(toolbar_icon(
            if pull.source { "pull-source" } else { "pull-github" },
            if pull.source { "Open on Source" } else { "Open on GitHub" },
            if pull.source { &crate::hugeicons::EXTERNAL_LINK } else { &crate::icons::GITHUB },
            false,
            c,
            move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
        ));
    }
    let body = match (&pull.detail, &pull.error) {
        (Some(pr), _) if pull.file.is_some() => pull_request_file(
            tab_id,
            pull,
            pr,
            pull.file.as_deref().unwrap_or(""),
            c,
            get_mut,
        ),
        (Some(pr), _) => pull_request_overview(tab_id, pull, pr, avatars, c, narrow, get_mut),
        (None, Some(error)) => error_state("pull-error", error, c, move |s: &mut S| {
            get_mut(s).load_pull_request(tab_id)
        }),
        (None, None) => state_message(
            "pull-loading",
            &format!("Loading #{}…", pull.number),
            c.muted,
        ),
    };
    let refresh_error = pull.detail.as_ref().and(pull.error.as_ref()).map(|error| {
        error_state("pull-refresh-error", error, c, move |s: &mut S| get_mut(s).load_pull_request(tab_id))
    });
    col()
        .key(format!("pull-detail-{}", pull.number))
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(bar)
        .children(refresh_error)
        .child(col().w_full().grow(1.).min_h(0.).min_w(0.).child(body))
        .children(review::panel(tab_id, pull, c, get_mut))
}

fn pull_request_overview<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    avatars: &PullAvatars,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let summary = &pr.summary;
    let status_fg = status_color(&summary.status, c);
    let author = summary.author.as_ref().map(|a| a.login.as_str());
    let commits = pr.commits.len();
    let title = row().w_full().gap(8.).items_start()
        .child(txt(&summary.title, TITLE, c.text).grow(1.).min_w(0.).shrink()
            .wrap().max_lines(2).help(summary.title.clone()))
        .child(row().h(22.).px(8.).gap(5.).items_center().radius(11.)
            .fill(status_fg.alpha(0.12))
            .child(status_icon(&summary.status, 13., c))
            .child(txt(status_label(&summary.status), BADGE, status_fg)));
    let facts = row().w_full().gap(6.).items_center()
        .child(txt(format!("#{}", summary.number), LABEL, c.secondary))
        .child(avatar(author, avatars.get(person_source(summary.author.as_ref(), true)), 18., c))
        .child(txt(author.unwrap_or("Unknown"), LABEL, c.text).truncate().min_w(0.).shrink())
        .child(txt(models::list_when(summary, models::now_secs()), META, c.muted))
        .child(el().grow(1.))
        .child(diff_stat(summary.additions, summary.deletions, c));
    let mut stats = row().w_full().gap(6.).items_center();
    if !summary.head_branch.is_empty() && !summary.base_branch.is_empty() {
        stats = stats.child(branch_chip(&summary.base_branch, c))
            .child(txt("←", LABEL, c.muted))
            .child(branch_chip(&summary.head_branch, c));
    }
    stats = stats.child(el().grow(1.));
    if let Some(status) = checks_status(&summary.checks) {
        stats = stats.child(row().gap(4.).items_center()
            .child(check_icon(status, 13., c))
            .child(txt(checks_text(&summary.checks), META, if status == "failure" { c.error } else { c.secondary })));
    } else {
        stats = stats.child(txt("No checks reported", META, c.muted));
    }
    let header = col().key("pull-header").w_full().gap(7.)
        .child(title).child(facts).child(stats);

    let counts = [0, pr.changed_files, summary.checks.total as u64, commits as u64];
    use rune_kit::headless::{TabItem, Tabs};
    let mut tabs = Tabs::new("pull-tabs").label("Pull request details")
        .selected(PullRequestTab::ALL.iter().position(|tab| *tab == pull.tab).unwrap_or(0))
        .tablist(row().w_full().flex_wrap().gap(2.).border_sides([0., 0., 1., 0.], c.edge));
    for (tab, count) in PullRequestTab::ALL.into_iter().zip(counts) {
        let glyph = match tab {
            PullRequestTab::Conversation => &crate::hugeicons::MESSAGE_SQUARE_TEXT,
            PullRequestTab::Files => &crate::hugeicons::FILE,
            PullRequestTab::Checks => &ICON_CHECK,
            PullRequestTab::Commits => &ICON_COMMIT,
        };
        let selected = tab == pull.tab;
        let fg = if selected { c.text } else { c.secondary };
        let id = format!("pull-tab-{}", tab.label().to_lowercase());
        let mut face = row().h(34.).px(if narrow { 5. } else { 9. }).gap(5.).center()
            .cursor(Cursor::Pointer).hover_fill(c.hover)
            .children((!narrow).then(|| icon(glyph, 14.).color(fg)))
            .child(txt(tab.label(), TAB, fg).key(id.clone()));
        if selected {
            face = face.border_sides([0., 0., 2., 0.], c.accent);
        }
        let mut label = tab.label().to_owned();
        if count > 0 {
            face = face.child(pill(&count.to_string(), fg, c.pill));
            label.push_str(&format!(" {count}"));
        }
        tabs = tabs.tab(TabItem::new(id, label).trigger(face));
    }
    let tabs = tabs.on_select(move |s: &mut S, index, _| {
        get_mut(s).set_pull_request_tab(tab_id, PullRequestTab::ALL[index])
    }).build_parts().0;
    let content = match pull.tab {
        PullRequestTab::Conversation => conversation(tab_id, pull, pr, avatars, c, get_mut),
        PullRequestTab::Files => files(tab_id, pull, pr, c, narrow, get_mut),
        PullRequestTab::Checks => checks(pr, c, get_mut),
        PullRequestTab::Commits => commit_list(pr, avatars, c),
    };
    col().w_full().grow(1.).min_h(0.).items_center()
        .child(scroll_body("pull-heading", 820., narrow).py(10.).gap(10.)
            .child(header).child(tabs))
        .child(scroll(scroll_body("pull-body", 820., narrow).py(6.).child(content))
            .key(format!("pull-scroll-{}", pull.tab.label())))
}

struct CommentContent<'a> {
    verb: &'a str,
    at: &'a str,
    body: &'a str,
    tone: Option<Color>,
}

fn comment_card<S: 'static>(
    key: String,
    person: Option<&Person>,
    avatars: &PullAvatars,
    CommentContent { verb, at, body, tone }: CommentContent<'_>,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let login = person.map(|person| person.login.as_str());
    let now = models::now_secs();
    let text_body = if body.trim().is_empty() {
        txt("No description provided.", BODY, c.muted)
    } else {
        markdown(body, c, get_mut)
    };
    card(c)
        .key(key)
        .min_w(0.)
        .clip_rounded(10.)
        .border(1., tone.unwrap_or(c.edge))
        .child(
            row()
                .w_full()
                .flex_wrap()
                .px(12.)
                .py(7.)
                .gap(5.)
                .items_center()
                .fill(c.pill.alpha(0.5))
                .border_sides([0., 0., 1., 0.], c.edge_soft)
                .child(avatar(login, avatars.get(person_source(person, true)), 22., c))
                .child(txt(login.unwrap_or("Someone"), LABEL, c.text))
                .child(txt(verb, META, c.muted))
                .child(txt(relative_time(at, now), META, c.muted)),
        )
        .child(el().w_full().px(12.).py(9.).child(text_body))
}

fn event(key: String, glyph: El, words: El) -> El {
    row()
        .key(key)
        .w_full()
        .gap(10.)
        .pl(6.)
        .items_center()
        .child(glyph)
        .child(words.shrink().min_w(0.))
}

fn conversation<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    avatars: &PullAvatars,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let now = models::now_secs();
    let summary = &pr.summary;
    let mut badges = row().w_full().flex_wrap().gap(6.).children(review_badge(summary.review.as_deref(), c));
    for label in &summary.labels {
        badges = badges.child(pill(&label.name, c.secondary, c.pill));
    }
    let mut list = col().key("pull-conversation").w_full().gap(12.)
        .children((summary.review.is_some() || !summary.labels.is_empty()).then_some(badges))
        .child(comment_card(
            "pull-opened".into(), summary.author.as_ref(), avatars,
            CommentContent { verb: "opened this pull request", at: &summary.created_at, body: &pr.body, tone: None },
            c, get_mut,
        ));
    let mut timeline = pr.timeline.iter().peekable();
    while let Some(entry) = timeline.next() {
        list = list.child(match entry {
            TimelineEntry::Commit { id, author, headline, at } => {
                let mut group = card(c).clip_rounded(10.)
                    .child(commit_row(id, author.as_deref(), headline, at, now, avatars, c)
                        .key(format!("timeline-commit-{id}")));
                while let Some(TimelineEntry::Commit { id, author, headline, at }) = timeline.peek().copied() {
                    group = group.child(commit_row(id, author.as_deref(), headline, at, now, avatars, c)
                        .key(format!("timeline-commit-{id}"))
                        .border_sides([1., 0., 0., 0.], c.edge_soft));
                    timeline.next();
                }
                group
            }
            TimelineEntry::Comment {
                id,
                author,
                body,
                at,
            } => comment_card(
                format!("timeline-comment-{id}"),
                author.as_ref(),
                avatars,
                CommentContent { verb: "commented", at, body, tone: None },
                c,
                get_mut,
            ),
            TimelineEntry::Review {
                id,
                author,
                body,
                at,
                state,
            } => {
                let verb = match state.as_str() {
                    "approved" => "approved these changes",
                    "changes-requested" => "requested changes",
                    "dismissed" => "had a review dismissed",
                    _ => "reviewed",
                };
                let login = author.as_ref().map(|a| a.login.as_str());
                let tone = match state.as_str() {
                    "approved" => Some(success(c).alpha(0.45)),
                    "changes-requested" => Some(c.error.alpha(0.45)),
                    _ => None,
                };
                if body.trim().is_empty() {
                    let glyph = match state.as_str() {
                        "approved" => check_icon("success", 13., c),
                        "changes-requested" => check_icon("failure", 13., c),
                        _ => check_icon("neutral", 13., c),
                    };
                    event(
                        format!("timeline-review-{id}"),
                        glyph,
                        txt(
                            format!(
                                "{} {verb} {}",
                                login.unwrap_or("Someone"),
                                relative_time(at, now)
                            ),
                            META,
                            c.muted,
                        )
                        .single_line(),
                    )
                } else {
                    comment_card(
                        format!("timeline-review-{id}"),
                        author.as_ref(),
                        avatars,
                        CommentContent { verb, at, body, tone },
                        c,
                        get_mut,
                    )
                }
            }
        });
    }
    let writable = pr.can_write && pull.error.is_none();
    let live = models::is_live(pr);
    if live && writable {
        list = list.child(merge_box(tab_id, pull, pr, c, get_mut));
    }
    if summary.status == "closed" && writable {
        list = list.child(
            row()
                .key("pull-closed")
                .w_full()
                .gap(8.)
                .items_center()
                .child(txt("This pull request is closed.", BODY, c.muted).grow(1.))
                .child(button(
                    "pull-reopen",
                    if pull.busy == Some("reopen") {
                        "Reopening…"
                    } else {
                        "Reopen"
                    },
                    pull.busy.is_none(),
                    false,
                    c,
                    move |s: &mut S| {
                        get_mut(s).act_on_pull_request(tab_id, PullRequestAction::Reopen)
                    },
                )),
        );
    }
    if let Some(notice) = &pull.notice {
        list = list.child(
            para(notice, META, success(c))
                .key("pull-notice")
                .role("status"),
        );
    }
    if let Some(error) = &pull.action_error {
        list = list.child(
            el().key("pull-action-error")
                .w_full()
                .px(12.)
                .py(8.)
                .radius(8.)
                .fill(c.error.alpha(0.1))
                .role("alert")
                .child(para(error, META, c.error)),
        );
    }
    if writable {
        list = list.child(comment_form(tab_id, pull, pr, c, get_mut));
    } else if !pr.can_write {
        list = list.child(para(
            if pull.source {
                "Select a line number in Files to review changes. Open on Source for the full discussion or to merge."
            } else {
                "Your GitHub account on the Tot host can read this repository but can’t change its pull requests."
            },
            META,
            c.muted,
        ));
    }
    list
}

fn comment_form<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let idle = pull.busy.is_none();
    let has_text = !pull.comment.text.trim().is_empty();
    let mut actions = row()
        .w_full()
        .flex_wrap()
        .gap(6.)
        .items_center()
        .child(el().grow(1.));
    if models::is_live(pr) && pr.summary.status != "draft" {
        actions = actions
            .child(button(
                "pull-approve",
                if pull.busy == Some("approve") {
                    "Approving…"
                } else {
                    "Approve"
                },
                idle,
                false,
                c,
                move |s: &mut S| {
                    let body = get_mut(s).pull_comment_edit(tab_id).text.clone();
                    get_mut(s).act_on_pull_request(tab_id, PullRequestAction::Approve(body))
                },
            ))
            .child(
                button(
                    "pull-request-changes",
                    if pull.busy == Some("request-changes") {
                        "Requesting…"
                    } else {
                        "Request changes"
                    },
                    idle && has_text,
                    false,
                    c,
                    move |s: &mut S| {
                        let body = get_mut(s).pull_comment_edit(tab_id).text.clone();
                        get_mut(s)
                            .act_on_pull_request(tab_id, PullRequestAction::RequestChanges(body))
                    },
                )
                .help(if has_text {
                    "Request changes".to_owned()
                } else {
                    "Explain what needs to change".to_owned()
                }),
            );
    }
    actions = actions.child(button(
        "pull-comment",
        if pull.busy == Some("comment") {
            "Commenting…"
        } else {
            "Comment"
        },
        idle && has_text,
        true,
        c,
        move |s: &mut S| get_mut(s).post_pull_comment(tab_id),
    ));
    card(c)
        .key("pull-comment-form")
        .padding(8.)
        .gap(6.)
        .child(
            text_input(&pull.comment, BODY)
                .key("pull-comment-input")
                .w_full()
                .min_h(72.)
                .padding(4.)
                .color(c.text)
                .label("Comment")
                .placeholder("Leave a comment", c.muted)
                .on_edit(move |s: &mut S| get_mut(s).pull_comment_edit(tab_id))
                .on_input_key(move |s: &mut S, event, tx| {
                    if event.key != Key::Enter || !(event.mods.cmd || event.mods.ctrl) {
                        return false;
                    }
                    if !tx.key_repeat() {
                        get_mut(s).post_pull_comment(tab_id);
                    }
                    true
                })
                // Plain Return starts a new line.
                .on_submit(move |s: &mut S, _| get_mut(s).pull_comment_edit(tab_id).insert("\n")),
        )
        .child(actions)
}

fn merge_box<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let idle = pull.busy.is_none();
    let mut rows = col().w_full();
    for (index, (ok, title)) in merge_rows(pr).into_iter().enumerate() {
        let glyph = match ok {
            Some(true) => check_icon("success", 15., c),
            Some(false) => check_icon("failure", 15., c),
            None => check_icon("neutral", 15., c),
        };
        let mut line = row()
            .key(format!("merge-row-{index}"))
            .w_full()
            .px(14.)
            .py(9.)
            .gap(9.)
            .items_center()
            .child(glyph)
            .child(para(title, BODY, c.text));
        if index > 0 {
            line = line.border_sides([1., 0., 0., 0.], c.edge_soft);
        }
        rows = rows.child(line);
    }
    let method = pull.merge_method.clone();
    let mut controls = row()
        .key("merge-controls")
        .w_full()
        .flex_wrap()
        .px(14.)
        .py(10.)
        .gap(6.)
        .items_center()
        .fill(c.pill.alpha(0.4))
        .border_sides([1., 0., 0., 0.], c.edge_soft);
    if pr.summary.status == "draft" {
        controls = controls.child(button(
            "pull-ready",
            if pull.busy == Some("ready") {
                "Marking ready…"
            } else {
                "Ready for review"
            },
            idle,
            true,
            c,
            move |s: &mut S| get_mut(s).act_on_pull_request(tab_id, PullRequestAction::Ready),
        ));
    } else if pull.confirming_merge {
        let head_sha = pr.head_sha.clone();
        let confirm = if pull.busy == Some("merge") {
            "Merging…".to_owned()
        } else {
            format!("Confirm {}", merge_method_label(&method).to_lowercase())
        };
        controls = controls
            .child(button(
                "pull-merge-confirm",
                &confirm,
                idle,
                true,
                c,
                move |s: &mut S| {
                    get_mut(s).act_on_pull_request(
                        tab_id,
                        PullRequestAction::Merge {
                            method: method.clone(),
                            head_sha: head_sha.clone(),
                        },
                    )
                },
            ))
            .child(button(
                "pull-merge-cancel",
                "Cancel",
                idle,
                false,
                c,
                move |s: &mut S| get_mut(s).confirm_merge(tab_id, false),
            ));
    } else {
        let blocked = merge_blocked(pr);
        controls = controls.child(button(
            "pull-merge",
            merge_method_label(&method),
            idle && !blocked,
            true,
            c,
            move |s: &mut S| get_mut(s).confirm_merge(tab_id, true),
        ));
        if pr.merge_methods.len() > 1 {
            controls = controls.child(
                chip(
                    "pull-merge-methods",
                    "Method ▾",
                    pull.choosing_method,
                    c,
                    move |s: &mut S| get_mut(s).toggle_merge_methods(tab_id),
                )
                .label("Choose merge method"),
            );
        }
    }
    controls = controls.child(el().grow(1.));
    if pr.summary.status == "open" {
        controls = controls.child(button(
            "pull-draft",
            if pull.busy == Some("draft") {
                "Converting…"
            } else {
                "Convert to draft"
            },
            idle,
            false,
            c,
            move |s: &mut S| get_mut(s).act_on_pull_request(tab_id, PullRequestAction::Draft),
        ));
    }
    controls = controls.child(button(
        "pull-close",
        if pull.busy == Some("close") {
            "Closing…"
        } else {
            "Close"
        },
        idle,
        false,
        c,
        move |s: &mut S| get_mut(s).act_on_pull_request(tab_id, PullRequestAction::Close),
    ));
    let mut boxed = card(c)
        .key("merge-box")
        .clip_rounded(10.)
        .child(rows)
        .child(controls);
    if pull.choosing_method && !pull.confirming_merge {
        let mut menu = col()
            .key("merge-methods")
            .w_full()
            .px(10.)
            .py(6.)
            .gap(2.)
            .border_sides([1., 0., 0., 0.], c.edge_soft);
        for option in &pr.merge_methods {
            let chosen = option.clone();
            menu = menu.child(chip(
                &format!("merge-method-{option}"),
                merge_method_label(option),
                *option == pull.merge_method,
                c,
                move |s: &mut S| get_mut(s).set_merge_method(tab_id, &chosen),
            ));
        }
        boxed = boxed.child(menu);
    }
    boxed
}

fn file_path(path: &str, c: &ThemeColors) -> El {
    let (folder, name) = split_path(path);
    row()
        .grow(1.)
        .min_w(0.)
        .help(path.to_owned())
        .child(txt(folder, MONO, c.muted).truncate_head().min_w(0.))
        .child(txt(name, MONO, c.text).truncate_middle().min_w(0.))
}

/// Longest changed-file list built whole. Past this, only rows near the viewport are built.
const EAGER_FILE_ROWS: usize = 100;
/// Height of one changed-file row, so unbuilt rows take their exact space.
const FILE_ROW_H: f32 = 34.;

fn files<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    if pr.files.is_empty() {
        return state_message("pull-files-empty", "No changed files", c.muted);
    }
    let largest = pr
        .files
        .iter()
        .map(|f| f.additions + f.deletions)
        .max()
        .unwrap_or(1)
        .max(1);
    let count = pull.viewed.len();
    let total = pr.files.len();
    let progress = if pr.changed_files > total as u64 {
        format!("{count}/{total} shown viewed · {} files total", pr.changed_files)
    } else {
        format!("{count}/{total} viewed")
    };
    let header = row().w_full().items_center().flex_wrap().gap(6.)
        .child(txt(progress, META, c.secondary).grow(1.))
        .child(chip("pull-hide-viewed", if pull.hide_viewed { "Show all" } else { "Hide viewed" },
            pull.hide_viewed, c, move |s: &mut S| get_mut(s).toggle_viewed_filter(tab_id)).press_on_return());
    let body = col().w_full().gap(8.).child(header);
    if pull.hide_viewed && count == total {
        return body.child(state_message("pull-all-viewed", "All listed files viewed", c.muted));
    }
    let colors = *c;
    let line = move |position: usize, index: usize, file: &PullRequestFile, viewed: bool| {
        let c = &colors;
        let path = file.path.clone();
        let mut line = row()
            .key(format!("pull-file-{index}"))
            .w_full()
            .px(12.)
            .py(8.)
            .gap(10.)
            .items_center()
            .role("button")
            .press_on_return()
            .label(format!("Changes to {}{}", file.path, if viewed { ", viewed" } else { "" }))
            .cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(c.hover)
            .on_press(move |s: &mut S| {
                get_mut(s).open_pull_request_file(tab_id, Some(path.clone()))
            })
            .children(viewed.then(|| txt("✓", LABEL, success(c))))
            .child(file_path(&file.path, c))
            .child(diff_stat(file.additions, file.deletions, c));
        if !narrow {
            let width = 48.;
            let add = width * file.additions as f32 / largest as f32;
            let del = width * file.deletions as f32 / largest as f32;
            line = line.child(
                row()
                    .w(width)
                    .h(6.)
                    .radius(3.)
                    .fill(c.pill)
                    .clip_rounded(3.)
                    .child(el().w(add).h_full().fill(success(c)))
                    .child(el().w(del).h_full().fill(c.error)),
            );
        }
        line = line.child(txt("›", LABEL, c.muted));
        if position > 0 {
            line = line.border_sides([1., 0., 0., 0.], c.edge_soft);
        }
        line
    };
    let shown = pr.files.iter().enumerate()
        .map(|(index, file)| (index, file, pull.viewed.contains(&file.path)))
        .filter(|&(_, _, viewed)| !(viewed && pull.hide_viewed));
    let list = card(c).key("pull-files").clip_rounded(10.);
    if shown.clone().count() <= EAGER_FILE_ROWS {
        return body.child(list.children(shown.enumerate()
            .map(|(position, (index, file, viewed))| line(position, index, file, viewed))));
    }
    let shown: Rc<[_]> = shown.map(|(index, file, viewed)| (index, file.clone(), viewed)).collect();
    let total = shown.len();
    let keys = shown.clone();
    let item = move |position: usize| {
        let (index, file, viewed) = &shown[position];
        col().w_full().role("listitem").position_in_set(position + 1, total)
            .child(line(position, *index, file, *viewed))
    };
    // Rows outside the window aren't built, so each row reports its place and the total. The last
    // row always is, so Shift+Tab from past the list starts there instead of skipping to the window.
    let last = item(total - 1).key(format!("pull-file-row-{}", keys[total - 1].0));
    let rows = col().w_full().growth(rune::GrowthSpec::default()).virtual_rows(total - 1, FILE_ROW_H,
        move |_: &S, position| format!("pull-file-row-{}", keys[position].0).into(),
        move |_: &S, position| item(position));
    body.child(list.child(col().key("pull-files-rows").w_full().role("list").label("Changed files")
        .child(rows).child(last)))
}

/// One changed file at a time, full height, like the project's Changes view.
fn pull_request_file<S: 'static>(
    tab_id: u64,
    pull: &PullRequestState,
    pr: &PullRequestDetail,
    path: &str,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let index = pr.files.iter().position(|f| f.path == path);
    let previous = index
        .and_then(|i| i.checked_sub(1))
        .and_then(|i| pr.files.get(i))
        .map(|f| f.path.clone());
    let next = index
        .and_then(|i| pr.files.get(i + 1))
        .map(|f| f.path.clone());
    let mut nav = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(chip(
            "pull-file-back",
            "← Files",
            false,
            c,
            move |s: &mut S| get_mut(s).open_pull_request_file(tab_id, None),
        ))
        .child(el().grow(1.));
    nav = nav
        .child(txt(
            format!("{}/{}", index.map_or(0, |i| i + 1), pr.files.len()),
            META,
            c.muted,
        ))
        .child(
            button(
                "pull-file-previous",
                "‹",
                previous.is_some(),
                false,
                c,
                move |s: &mut S| get_mut(s).open_pull_request_file(tab_id, previous.clone()),
            )
            .label("Previous file"),
        )
        .child(
            button(
                "pull-file-next",
                "›",
                next.is_some(),
                false,
                c,
                move |s: &mut S| get_mut(s).open_pull_request_file(tab_id, next.clone()),
            )
            .label("Next file"),
        );
    // The path gets its own line so the navigation never squeezes it in a slim pane.
    let mut title = row().key("pull-file-title").w_full().gap(10.).items_center().child(file_path(path, c));
    let file = index.and_then(|i| pr.files.get(i));
    if let Some(file) = file {
        title = title.child(diff_stat(file.additions, file.deletions, c));
    }
    let viewed = pull.viewed.contains(path);
    nav = nav.flex_wrap().child(chip("pull-toggle-viewed",
        if viewed { "✓ Viewed" } else if pull.viewed.len() + 1 == pr.files.len() { "Mark viewed" } else { "Viewed & next" },
        viewed, c, move |s: &mut S| get_mut(s).toggle_file_viewed(tab_id))
        .press_on_return().help(if viewed { "Mark unviewed" } else { "Mark viewed locally and move to the next unviewed file" }));
    let bar = col()
        .key("pull-file-bar")
        .w_full()
        .px(10.)
        .py(6.)
        .gap(6.)
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(nav)
        .child(title);
    let body: El = if let Some(error) = &pull.patch_error {
        error_state("pull-file-error", error, c, move |s: &mut S| {
            let state = get_mut(s);
            let open = state.pull_file(tab_id);
            state.open_pull_request_file(tab_id, open)
        })
    } else {
        pull_file_diff::view(tab_id, path, file, pull, c, get_mut)
    };
    col()
        .key("pull-file")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(bar)
        .child(body)
}

fn checks<S: 'static>(
    pr: &PullRequestDetail,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    if pr.check_runs.is_empty() {
        return state_message(
            "pull-checks-empty",
            "No checks on this pull request",
            c.muted,
        );
    }
    let mut list = card(c).key("pull-checks").clip_rounded(10.);
    for (index, check) in sorted_checks(&pr.check_runs).into_iter().enumerate() {
        let mut info = col()
            .grow(1.)
            .min_w(0.)
            .child(txt(&check.name, BODY, c.text).single_line());
        if let Some(detail) = check.workflow.as_ref().or(check.description.as_ref()) {
            info = info.child(txt(detail, META, c.muted).single_line());
        }
        let mut line = row()
            .key(format!("pull-check-{index}"))
            .w_full()
            .px(12.)
            .py(8.)
            .gap(10.)
            .items_center()
            .child(check_icon(&check.status, 15., c))
            .child(info);
        if let Some(url) = check.url.clone().filter(|u| u.starts_with("https://")) {
            line = line.child(chip(
                &format!("pull-check-details-{index}"),
                "Details",
                false,
                c,
                move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
            ));
        }
        if index > 0 {
            line = line.border_sides([1., 0., 0., 0.], c.edge_soft);
        }
        list = list.child(line);
    }
    list
}

fn commit_row(
    sha: &str, author: Option<&str>, headline: &str, at: &str,
    now: i64, avatars: &PullAvatars, c: &ThemeColors,
) -> El {
    let mut byline = author.unwrap_or("Unknown").to_owned();
    if !at.is_empty() {
        byline.push_str(&format!(" · {}", relative_time(at, now)));
    }
    row().w_full().px(12.).py(8.).gap(10.).items_center()
        .child(avatar(author, avatars.get(author.and_then(login_source)), 20., c))
        .child(col().grow(1.).min_w(0.)
            .child(txt(headline, BODY, c.text).single_line().help(headline.to_owned()))
            .child(txt(byline, META, c.muted).single_line()))
        .child(el().px(6.).py(1.).radius(5.).fill(c.pill)
            .child(txt(sha.chars().take(7).collect::<String>(), MONO, c.secondary)))
}

fn commit_list(pr: &PullRequestDetail, avatars: &PullAvatars, c: &ThemeColors) -> El {
    if pr.commits.is_empty() {
        return state_message("pull-commits-empty", "No commits", c.muted);
    }
    let now = models::now_secs();
    let mut list = card(c).key("pull-commits").clip_rounded(10.);
    for (index, commit) in pr.commits.iter().rev().enumerate() {
        let mut line = commit_row(
            &commit.sha, commit.author.as_deref(), &commit.headline,
            commit.at.as_deref().unwrap_or_default(), now, avatars, c,
        ).key(format!("pull-commit-{index}"));
        if index > 0 {
            line = line.border_sides([1., 0., 0., 0.], c.edge_soft);
        }
        list = list.child(line);
    }
    list
}

// ---------------------------------------------------------------------------------------------
// Project changes and dev links

/// The project's live dev pages, opened in the Work area browser.
pub fn dev_link_buttons<S: 'static>(
    wa: &WorkAreaState,
    project_id: &str,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> Vec<El> {
    models::dev_links(&wa.project_jobs.live_pages, project_id)
        .into_iter()
        .enumerate()
        .map(|(index, (name, url))| {
            chip(
                &format!("dev-link-{index}"),
                &name,
                false,
                c,
                move |s: &mut S| get_mut(s).request_open_url_in_browser(url.clone()),
            )
            .help(name.clone())
        })
        .collect()
}
