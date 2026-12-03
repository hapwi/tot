//! Rune views for the project tools that match Tot 0.79's web Work area: Brief, Pull requests
//! (list and in-app detail with the user's actions), and dev
//! links. Each view stacks into one column in a narrow window.

use super::avatars::{PullAvatars, login_source, person_source};
use super::models::{
    self, Brief, Person, PullRequestAction, PullRequestDetail, PullRequestFilter, PullRequestSummary,
    TimelineEntry, checks_status, checks_text, merge_blocked, merge_method_label, merge_rows,
    note_label, relative_time, review_label, sorted_checks, split_path, stage_label, status_label,
};
use super::state::{PullRequestState, PullRequestTab};

pub mod workspace;
use crate::{
    appearance::ThemeColors,
    work_area::{ProjectTab, WorkAreaState},
};
use rune::{Color, Cursor, El, Icon, Image, Key, ScrollSpec, SurfaceFit, TextStyle, col, el, icon, row, text, text_input};

const TITLE: TextStyle = TextStyle::new(16., 600.).lh(22.);
const SECTION: TextStyle = TextStyle::new(11., 600.).lh(15.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const BODY: TextStyle = TextStyle::new(13., 400.).lh(19.);
const META: TextStyle = TextStyle::new(11.5, 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const TAB: TextStyle = TextStyle::new(12., 500.).lh(16.);
const MONO: TextStyle = TextStyle::new(11., 400.).lh(16.).mono();
const CODE: TextStyle = TextStyle::new(12., 400.).lh(18.).mono();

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
const ICON_PENDING: Icon = Icon {
    name: "wap-pending",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2.2"/>"#,
};
const ICON_PULL: Icon = Icon {
    name: "wap-pull",
    view: 16.0,
    body: r#"<circle cx="4.5" cy="3.8" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="4.5" cy="12.2" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="11.5" cy="12.2" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M4.5 5.4V10.6M11.5 10.6V6.4C11.5 5.3 10.8 4.6 9.7 4.6H7.6M8.9 3.2L7.5 4.6L8.9 6" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const ICON_MERGE: Icon = Icon {
    name: "wap-merge",
    view: 16.0,
    body: r#"<circle cx="4.5" cy="3.8" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="4.5" cy="12.2" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="11.5" cy="8" r="1.6" fill="none" stroke="currentColor" stroke-width="1.35"/><path d="M4.5 5.4V10.6M4.5 5.6C5.2 7.4 7.4 8 9.9 8" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>"#,
};
const ICON_REFRESH: Icon = Icon {
    name: "wap-refresh",
    view: 16.0,
    body: r#"<path d="M12.6 6.2A5 5 0 1 0 13 9.4M12.8 2.9V6.4H9.3" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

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
        .child(icon(&ICON_REFRESH, 13.).color(if loading { c.action } else { c.muted }))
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

fn status_color(status: &str, c: &ThemeColors) -> Color {
    match status {
        "open" => success(c),
        "merged" => c.accent,
        "closed" => c.error,
        _ => c.muted,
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

fn markdown(body: &str, c: &ThemeColors) -> El {
    let prose = rune_kit::MarkdownStyle::neutral(c.dark);
    rune_kit::Markdown::new(body)
        .autolink(true)
        .selectable(true)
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
                        "Your project bot can recall these details when they matter to a request.",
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
                .child(txt("No brief yet", LABEL, c.text))
                .child(
                    para(
                        "Tell Tot where this project is going, what’s decided and how you like the work done. It fills in as work finishes.",
                        META,
                        c.muted,
                    )
                    .align(rune::Align::Center)
                    .max_w(380.),
                )
                .child(button("brief-set-direction", "Set direction with Tot", true, false, c, move |s: &mut S| {
                    get_mut(s).reference(ask.clone())
                })),
        );
    }
    body = brief_sections(body, tab_id, brief, &title, extra.artifact_loading.as_deref(),
        extra.artifact_error.as_deref(), c, narrow, get_mut);
    scroll(body)
}

fn brief_sections<S: 'static>(
    mut body: El,
    tab_id: u64,
    brief: &Brief,
    title: &str,
    artifact_loading: Option<&str>,
    artifact_error: Option<&str>,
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
                    Some("From open goals, unfinished work and commitments. Nothing starts until you ask."),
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
    let mut filters = row().gap(4.).items_center();
    for filter in PullRequestFilter::ALL {
        filters = filters.child(chip(
            &format!("pulls-filter-{}", filter.wire()),
            filter.label(),
            pulls.filter == filter,
            c,
            move |s: &mut S| get_mut(s).set_pull_request_filter(tab_id, filter),
        ));
    }
    let shown = pulls.shown();
    let mut top = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(filters)
        .child(el().grow(1.));
    if let Some(list) = shown
        && !narrow
        && !list.repository.is_empty()
    {
        top = top.child(
            txt(&list.repository, META, c.muted)
                .single_line()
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
    } else if let Some(found) = shown {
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
                list = list.child(pull_request_row(tab_id, pr, &p.extra.avatars, now, c, narrow, get_mut));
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
    } else {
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
    avatars: &PullAvatars,
    now: i64,
    c: &ThemeColors,
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let number = pr.number;
    let author = pr.author.as_ref().map(|a| a.login.as_str());
    let mut title_line = row().w_full().gap(6.).items_center().child(
        txt(&pr.title, LABEL, c.text)
            .truncate()
            .help(pr.title.clone())
            .min_w(0.),
    );
    if !narrow {
        for label in pr.labels.iter().take(2) {
            title_line = title_line.child(pill(&label.name, c.muted, c.pill));
        }
    }
    let meta = row()
        .w_full()
        .gap(6.)
        .items_center()
        .child(avatar(author, avatars.get(person_source(pr.author.as_ref(), false)), 16., c))
        .child(
            txt(
                format!(
                    "#{} · {} · {}",
                    pr.number,
                    author.unwrap_or("unknown"),
                    models::list_when(pr, now)
                ),
                META,
                c.muted,
            )
            .truncate()
            .min_w(0.),
        );
    let mut side = row().gap(6.).items_center();
    if let Some(badge) = review_badge(pr.review.as_deref(), c) {
        side = side.child(badge);
    }
    if let Some(status) = checks_status(&pr.checks) {
        side = side.child(check_icon(status, 14., c).help(checks_text(&pr.checks)));
    }
    side = side.child(diff_stat(pr.additions, pr.deletions, c));
    let mut info = col()
        .grow(1.)
        .min_w(0.)
        .gap(4.)
        .child(title_line)
        .child(meta);
    let mut item = row()
        .key(format!("pull-{}", pr.number))
        .w_full()
        .px(10.)
        .py(9.)
        .gap(10.)
        .items_start()
        .radius(8.)
        .role("button")
        .label(format!(
            "#{} {}, {}",
            pr.number,
            pr.title,
            status_label(&pr.status)
        ))
        .cursor(Cursor::Pointer)
        .focusable(true)
        .hover_fill(c.hover)
        .on_press(move |s: &mut S| get_mut(s).open_pull_request(tab_id, number))
        .child(status_icon(&pr.status, 16., c).mt(1.));
    if narrow {
        info = info.child(side);
        item = item.child(info);
    } else {
        item = item.child(info).child(side);
    }
    item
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
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(chip(
            "pull-back",
            "← Pull requests",
            false,
            c,
            move |s: &mut S| get_mut(s).close_pull_request(tab_id),
        ))
        .child(el().grow(1.))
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
    {
        bar = bar.child(chip(
            "pull-github",
            "GitHub ↗",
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
    col()
        .key(format!("pull-detail-{}", pull.number))
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(bar)
        .child(col().w_full().grow(1.).min_h(0.).min_w(0.).child(body))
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
    let mut facts = row()
        .w_full()
        .flex_wrap()
        .gap(6.)
        .items_center()
        .child(
            row()
                .h(22.)
                .px(8.)
                .gap(5.)
                .items_center()
                .radius(11.)
                .fill(status_fg.alpha(0.12))
                .child(status_icon(&summary.status, 13., c))
                .child(txt(status_label(&summary.status), BADGE, status_fg)),
        )
        .child(avatar(author, avatars.get(person_source(summary.author.as_ref(), true)), 18., c))
        .child(txt(author.unwrap_or("Someone"), LABEL, c.text))
        .child(txt(
            format!(
                "{} {commits} {} into",
                if summary.status == "merged" {
                    "merged"
                } else {
                    "wants to merge"
                },
                if commits == 1 { "commit" } else { "commits" }
            ),
            META,
            c.muted,
        ))
        .child(branch_chip(&summary.base_branch, c))
        .child(txt("from", META, c.muted))
        .child(branch_chip(&summary.head_branch, c));
    let mut stats = row()
        .w_full()
        .flex_wrap()
        .gap(10.)
        .items_center()
        .child(diff_stat(summary.additions, summary.deletions, c))
        .child(txt(
            format!(
                "{} {}",
                pr.changed_files,
                if pr.changed_files == 1 {
                    "file"
                } else {
                    "files"
                }
            ),
            META,
            c.muted,
        ));
    if let Some(status) = checks_status(&summary.checks) {
        stats = stats.child(
            row()
                .gap(4.)
                .items_center()
                .child(check_icon(status, 13., c))
                .child(txt(checks_text(&summary.checks), META, c.muted)),
        );
    }
    if let Some(badge) = review_badge(summary.review.as_deref(), c) {
        stats = stats.child(badge);
    }
    for label in &summary.labels {
        stats = stats.child(pill(&label.name, c.secondary, c.pill));
    }
    facts = facts.min_w(0.);
    let header = col()
        .key("pull-header")
        .w_full()
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(6.)
                .items_start()
                .child(para(&summary.title, TITLE, c.text).shrink())
                .child(txt(format!("#{}", summary.number), TITLE, c.muted).single_line()),
        )
        .child(facts)
        .child(stats);

    let counts = [
        pr.timeline
            .iter()
            .filter(|e| !matches!(e, TimelineEntry::Commit { .. }))
            .count() as u64,
        pr.changed_files,
        summary.checks.total as u64,
        commits as u64,
    ];
    let mut tabs = row()
        .key("pull-tabs")
        .w_full()
        .flex_wrap()
        .gap(4.)
        .items_center()
        .py(6.)
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    for (tab, count) in PullRequestTab::ALL.into_iter().zip(counts) {
        tabs = tabs.child(chip(
            &format!("pull-tab-{}", tab.label().to_lowercase()),
            &format!("{} {count}", tab.label()),
            pull.tab == tab,
            c,
            move |s: &mut S| get_mut(s).set_pull_request_tab(tab_id, tab),
        ));
    }
    let content = match pull.tab {
        PullRequestTab::Conversation => conversation(tab_id, pull, pr, avatars, c, narrow, get_mut),
        PullRequestTab::Files => files(tab_id, pr, c, narrow, get_mut),
        PullRequestTab::Checks => checks(pr, c, get_mut),
        PullRequestTab::Commits => commit_list(pr, avatars, c),
    };
    scroll(
        scroll_body("pull-body", 820., narrow)
            .gap(12.)
            .child(header)
            .child(tabs)
            .child(content),
    )
}

fn comment_card(
    key: String,
    person: Option<&Person>,
    avatars: &PullAvatars,
    verb: &str,
    at: &str,
    body: &str,
    tone: Option<Color>,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let login = person.map(|person| person.login.as_str());
    let now = models::now_secs();
    let text_body = if body.trim().is_empty() {
        txt("No description provided.", BODY, c.muted)
    } else {
        markdown(body, c)
    };
    let inner = card(c)
        .grow(1.)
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
                .child(txt(login.unwrap_or("Someone"), LABEL, c.text))
                .child(txt(verb, META, c.muted))
                .child(txt(relative_time(at, now), META, c.muted)),
        )
        .child(el().w_full().px(12.).py(9.).child(text_body));
    let mut line = row().key(key).w_full().gap(10.).items_start();
    if !narrow {
        line = line.child(avatar(login, avatars.get(person_source(person, true)), 28., c));
    }
    line.child(inner)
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
    narrow: bool,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let now = models::now_secs();
    let summary = &pr.summary;
    let mut list = col()
        .key("pull-conversation")
        .w_full()
        .gap(14.)
        .child(comment_card(
            "pull-opened".into(),
            summary.author.as_ref(),
            avatars,
            "opened this",
            &summary.created_at,
            &pr.body,
            None,
            c,
            narrow,
        ));
    for entry in &pr.timeline {
        list = list.child(match entry {
            TimelineEntry::Commit {
                id,
                author,
                headline,
                ..
            } => event(
                format!("timeline-commit-{id}"),
                icon(&ICON_PENDING, 12.).color(c.muted),
                txt(
                    format!(
                        "{headline} {}{}",
                        id.chars().take(7).collect::<String>(),
                        author
                            .as_deref()
                            .map(|a| format!(" · {a}"))
                            .unwrap_or_default()
                    ),
                    META,
                    c.muted,
                )
                .single_line(),
            ),
            TimelineEntry::Comment {
                id,
                author,
                body,
                at,
            } => comment_card(
                format!("timeline-comment-{id}"),
                author.as_ref(),
                avatars,
                "commented",
                at,
                body,
                None,
                c,
                narrow,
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
                        verb,
                        at,
                        body,
                        tone,
                        c,
                        narrow,
                    )
                }
            }
        });
    }
    let live = models::is_live(pr);
    if live && pr.can_write {
        list = list.child(merge_box(tab_id, pull, pr, c, get_mut));
    }
    if summary.status == "merged" {
        let mut merged = card(c)
            .key("pull-merged")
            .px(14.)
            .py(10.)
            .gap(2.)
            .border(1., c.accent.alpha(0.4))
            .child(
                row()
                    .gap(8.)
                    .items_center()
                    .child(icon(&ICON_MERGE, 16.).color(c.accent))
                    .child(txt("Merged", LABEL, c.text)),
            );
        if let Some(at) = &summary.merged_at {
            merged = merged.child(
                row()
                    .flex_wrap()
                    .gap(5.)
                    .items_center()
                    .child(txt(
                        format!("{} into", relative_time(at, now)),
                        META,
                        c.muted,
                    ))
                    .child(branch_chip(&summary.base_branch, c)),
            );
        }
        list = list.child(merged);
    }
    if summary.status == "closed" && pr.can_write {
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
    if pr.can_write {
        list = list.child(comment_form(tab_id, pull, pr, c, get_mut));
    } else {
        list = list.child(para(
            "Your GitHub account on the Tot host can read this repository but can’t change its pull requests.",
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

fn files<S: 'static>(
    tab_id: u64,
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
    let mut list = card(c).key("pull-files").clip_rounded(10.);
    for (index, file) in pr.files.iter().enumerate() {
        let path = file.path.clone();
        let mut line = row()
            .key(format!("pull-file-{index}"))
            .w_full()
            .px(12.)
            .py(8.)
            .gap(10.)
            .items_center()
            .role("button")
            .label(format!("Changes to {}", file.path))
            .cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(c.hover)
            .on_press(move |s: &mut S| {
                get_mut(s).open_pull_request_file(tab_id, Some(path.clone()))
            })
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
        if index > 0 {
            line = line.border_sides([1., 0., 0., 0.], c.edge_soft);
        }
        list = list.child(line);
    }
    list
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
    if let Some(file) = index.and_then(|i| pr.files.get(i)) {
        title = title.child(diff_stat(file.additions, file.deletions, c));
    }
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
    } else if let Some(patch) = pull.patch_for(path) {
        let view = col().w_full().grow(1.).min_h(0.).min_w(0.);
        let view = if pull.wrap_diff { view.scroll(ScrollSpec::default()) } else { view.scroll_xy() };
        col().w_full().grow(1.).min_h(0.).min_w(0.)
            .child(row().w_full().flex_wrap().px(10.).py(4.).gap(6.)
                .child(chip("pull-file-wrap", if pull.wrap_diff { "Wrap: On" } else { "Wrap: Off" },
                    pull.wrap_diff, c, move |s: &mut S| get_mut(s).toggle_pull_diff_wrap(tab_id)))
                .child(copy_button::<S>("pull-file-copy", "Copy diff", patch.to_owned(), c)))
            .child(view.child(super::code::diff(path, patch, pull.wrap_diff, "pull-file-diff", c)))
    } else if pull.patch_loading || pull.patches.is_none() {
        state_message("pull-file-loading", "Loading changes…", c.muted)
    } else {
        state_message(
            "pull-file-limited",
            "GitHub has no text diff for this file. It may be binary, a pure rename or too large.",
            c.muted,
        )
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

fn commit_list(pr: &PullRequestDetail, avatars: &PullAvatars, c: &ThemeColors) -> El {
    if pr.commits.is_empty() {
        return state_message("pull-commits-empty", "No commits", c.muted);
    }
    let now = models::now_secs();
    let mut list = card(c).key("pull-commits").clip_rounded(10.);
    for (index, commit) in pr.commits.iter().rev().enumerate() {
        let when = commit
            .at
            .as_deref()
            .map(|at| relative_time(at, now))
            .unwrap_or_default();
        let mut line = row()
            .key(format!("pull-commit-{index}"))
            .w_full()
            .px(12.)
            .py(8.)
            .gap(10.)
            .items_center()
            .child(avatar(commit.author.as_deref(), avatars.get(commit.author.as_deref().and_then(login_source)), 20., c))
            .child(
                col()
                    .grow(1.)
                    .min_w(0.)
                    .child(txt(&commit.headline, BODY, c.text).single_line())
                    .child(
                        txt(
                            format!("{} · {when}", commit.author.as_deref().unwrap_or("Unknown")),
                            META,
                            c.muted,
                        )
                        .single_line(),
                    ),
            )
            .child(el().px(6.).py(1.).radius(5.).fill(c.pill).child(txt(
                commit.sha.chars().take(7).collect::<String>(),
                MONO,
                c.muted,
            )));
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

/// "Reference in message": puts `` `path` in Project `` into the conversation's draft.
pub fn reference_button<S: 'static>(
    key: &str,
    path: &str,
    project_title: &str,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let text = format!("`{path}` in {project_title}");
    chip(key, "Reference in message", false, c, move |s: &mut S| {
        get_mut(s).reference(text.clone())
    })
}

/// Copies the shown file or diff to the clipboard.
pub fn copy_button<S: 'static>(key: &str, label: &str, content: String, c: &ThemeColors) -> El {
    row()
        .key(key.to_owned())
        .h(26.)
        .px(9.)
        .items_center()
        .radius(7.)
        .role("button")
        .label(label)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .hover_fill(c.hover)
        .on_press_tx(move |_: &mut S, tx| tx.copy(content.clone()))
        .child(txt("Copy", TAB, c.secondary))
}
