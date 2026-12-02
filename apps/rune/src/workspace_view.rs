use super::{Page, State};
use crate::host::{Channel, Worker};
use rune::{Color, Cx, El, ScrollSpec, TextStyle, col, el, row, text, text_input};

const BODY: TextStyle = TextStyle::new(14., 400.).lh(21.);
const TITLE: TextStyle = TextStyle::new(15., 500.).lh(21.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const META: TextStyle = TextStyle::new(11., 400.).lh(16.);

struct Colors {
    bg: Color,
    side: Color,
    text: Color,
    muted: Color,
    edge: Color,
    raised: Color,
    active: Color,
    working: Color,
    waiting: Color,
    action: Color,
}
impl Colors {
    fn new(dark: bool) -> Self {
        let pick = |light, deep| rune::color::hex(if dark { deep } else { light }).unwrap();
        Self {
            bg: pick("#FBFAF8", "#101011"),
            side: pick("#F3F2EF", "#09090B"),
            text: pick("#232327", "#E8E7E5"),
            muted: pick("#62616B", "#9D9A9F"),
            edge: pick("#DDDCDA", "#29292C"),
            raised: pick("#FFFFFF", "#1C1C1F"),
            active: pick("#E4E2E2", "#232325"),
            working: pick("#277761", "#87BAA7"),
            action: pick("#6A4683", "#CDB1DA"),
            waiting: pick("#915B20", "#E3A4DE"),
        }
    }
    fn status(&self, value: &str) -> Color {
        match value {
            "Working" => self.working,
            "Needs your response" | "Approval needed" => self.waiting,
            _ => self.muted,
        }
    }
}
fn label(t: &str, font: TextStyle, color: Color) -> El {
    text(t.to_owned()).font(font).color(color)
}
fn mark(s: &State, c: Option<&Channel>, size: f32, colors: &Colors) -> El {
    let icon = match c {
        None => Some(&s.orb),
        Some(c) if c.self_source => Some(&s.orb),
        Some(c) => c
            .project_id
            .as_ref()
            .and_then(|id| s.marks.get(id))
            .and_then(Option::as_ref)
            .map(|i| i.pixels()),
    };
    let tile = el().size(size, size);
    if let Some(icon) = icon {
        return tile.pixels_fit(icon, rune::SurfaceFit::Fit);
    }
    let name = c.map(|c| c.name.as_str()).unwrap_or("");
    let initials: String = name
        .split(|ch: char| !ch.is_alphanumeric())
        .filter_map(|part| part.chars().next())
        .take(2)
        .flat_map(char::to_uppercase)
        .collect();
    // Keep projects recognizable when their host has no custom artwork.
    let palettes = [
        ("#523E59", "#F0D3F3"),
        ("#354D50", "#C9EBE6"),
        ("#514437", "#F5DDC0"),
        ("#3F465E", "#D9E1FF"),
    ];
    let index = name
        .bytes()
        .fold(0usize, |n, b| n.wrapping_mul(31).wrapping_add(b as usize));
    let (base, ink) = palettes[index % palettes.len()];
    tile.center()
        .radius(5.)
        .fill(rune::color::hex(base).unwrap())
        .child(label(
            &initials,
            META,
            rune::color::hex(ink).unwrap_or(colors.text),
        ))
}
fn button(page: Page, s: &State, c: &Colors, name: String) -> El {
    let key = match &page {
        Page::Main => "main".to_owned(),
        Page::Project(id) => format!("project/{id}"),
        Page::Worker { thread, .. } => format!("worker/{thread}"),
    };
    let selected = !s.in_flight && page == s.page;
    let mut button = row()
        .key(key)
        .w_full()
        .min_h(44.)
        .gap(10.)
        .px(9.)
        .py(6.)
        .items_center()
        .role("button")
        .label(name)
        .focusable(true)
        .radius(8.)
        .hover_fill(c.active)
        .on_press(move |s: &mut State| s.open(page.clone()));
    if selected {
        button = button.fill(c.active);
    }
    button
}
fn worker_button(s: &State, project: &Channel, worker: &Worker, status: &str, c: &Colors) -> El {
    let details = if worker.name() == worker.title {
        status.to_string()
    } else {
        format!("{} · {status}", worker.name())
    };
    let node = button(
        Page::Worker {
            project: project.id.clone(),
            thread: worker.thread_id.clone(),
        },
        s,
        c,
        format!("{} · {details}", worker.title),
    )
    .child(
        col()
            .w(12.)
            .items_center()
            .child(el().size(5., 5.).radius(3.).fill(c.status(status))),
    )
    .child(
        col()
            .grow(1.)
            .shrink()
            .min_w(0.)
            .gap(2.)
            .items_start()
            .child(label(&worker.title, LABEL, c.text).w_full().max_lines(2))
            .child(label(&details, META, c.muted).w_full().max_lines(2)),
    );
    col().w_full().pl(15.).child(node)
}
fn navigation(s: &State, c: &Colors, width: f32, narrow: bool) -> El {
    let mut nav = col()
        .key("channels")
        .w(width)
        .h_full()
        .fill(c.side)
        .px(10.)
        .pt(8.);
    if !s.embedded {
        let home = if s.desktop_navigation {
            utility("main-chat", "Main chat", c)
        } else {
            button(Page::Main, s, c, "Main chat".into())
        };
        nav = nav.child(home.min_h(48.).child(mark(s, None, 26., c)).child(label(
            "Main chat",
            TITLE,
            c.text,
        )));
    }
    let task_count: usize = s
        .catalog
        .project_bots
        .iter()
        .map(|p| {
            p.workers
                .iter()
                .filter(|w| w.run.activity().is_some())
                .count()
        })
        .sum();
    let mut flight = row()
        .w_full()
        .min_h(if narrow { 44. } else { 34. })
        .px(10.)
        .gap(9.)
        .items_center()
        .radius(7.)
        .hover_fill(c.raised)
        .key("open-flight")
        .role("button")
        .label("Open work in flight")
        .focusable(true)
        .on_press(|s: &mut State| {
            s.in_flight = true;
            s.sidebar = false;
        })
        .child(label("◌", TITLE, c.muted))
        .child(label("In flight", LABEL, c.text).grow(1.));
    if task_count > 0 {
        flight = flight.child(label(&task_count.to_string(), META, c.muted));
    }
    if s.in_flight {
        flight = flight.fill(c.active);
    }
    nav = nav
        .child(flight)
        .child(label("Projects", META, c.muted).px(9.).pt(22.).pb(7.))
        .child(
            row()
                .w_full()
                .h(if narrow { 44. } else { 32. })
                .px(9.)
                .items_center()
                .fill(c.bg)
                .radius(7.)
                .border(1., c.edge)
                .child(
                    text_input(&s.project_filter, LABEL)
                        .w_full()
                        .h(30.)
                        .py(5.)
                        .key("project-search")
                        .color(c.text)
                        .label("Find a project")
                        .placeholder("Find a project…", c.muted)
                        .on_edit(|s: &mut State| &mut s.project_filter),
                ),
        );
    let mut projects = col()
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .pt(6.)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    let filter = s.project_filter.text.trim().to_lowercase();
    let mut visible = 0;
    for p in &s.catalog.project_bots {
        if !p.name.to_lowercase().contains(&filter) {
            continue;
        }
        let mut item = button(Page::Project(p.id.clone()), s, c, p.name.clone())
            .min_h(if narrow { 44. } else { 34. })
            .py(4.)
            .child(mark(s, Some(p), 20., c))
            .child(
                label(&p.name, LABEL, c.text)
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
            );
        if let Some(state) = p.activity() {
            item = item.child(el().size(6., 6.).radius(3.).fill(c.status(state)));
        }
        projects = projects.child(item);
        visible += 1;
    }
    if let Some(err) = &s.catalog_error {
        projects = projects.child(label(err, META, c.waiting).w_full().wrap().padding(8.));
    } else if visible == 0 {
        let msg = if !filter.is_empty() {
            "No matching projects"
        } else if s.refresh.is_pending() {
            "Loading…"
        } else {
            "No projects"
        };
        projects = projects.child(label(msg, META, c.muted).padding(8.));
    }
    nav = nav.child(projects);
    if s.desktop_navigation {
        let footer = row()
            .w_full()
            .items_center()
            .gap(4.)
            .py(7.)
            .border_sides([1., 0., 0., 0.], c.edge)
            .child(
                utility("usage", "Usage", c)
                    .grow(1.)
                    .child(label("Usage", LABEL, c.text)),
            )
            .child(
                utility("settings", "Settings", c)
                    .grow(1.)
                    .child(label("Settings", LABEL, c.text)),
            );
        nav = nav.child(footer);
    }
    nav
}
fn utility(route: &'static str, name: &str, c: &Colors) -> El {
    row()
        .key(route)
        .min_h(36.)
        .px(9.)
        .gap(8.)
        .items_center()
        .radius(6.)
        .role("button")
        .label(name)
        .focusable(true)
        .hover_fill(c.active)
        .on_press(move |_: &mut State| {
            use std::io::Write;
            let _ = writeln!(std::io::stdout().lock(), "{route}");
        })
}
fn flight_view(s: &State, c: &Colors, narrow: bool) -> El {
    let mut page = col()
        .key("flight-page")
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .fill(c.bg)
        .radius(if narrow { 0. } else { 12. })
        .items_center();
    if narrow {
        page = page.child(open_channels(c));
    }
    let mut list = col()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .w_full()
        .px(if narrow { 16. } else { 32. })
        .pt(26.)
        .items_center()
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    list = list.child(
        label("In flight", TextStyle::new(22., 600.).lh(30.), c.text)
            .w_full()
            .max_w(720.)
            .pb(14.),
    );
    let mut groups = 0;
    for p in &s.catalog.project_bots {
        let active: Vec<_> = p
            .workers
            .iter()
            .filter_map(|w| Some((w, w.run.activity()?)))
            .collect();
        if active.is_empty() && p.activity().is_none() {
            continue;
        }
        let lead = button(
            Page::Project(p.id.clone()),
            s,
            c,
            format!("Open {}", p.name),
        )
        .key(format!("flight-project/{}", p.id))
        .child(mark(s, Some(p), 24., c))
        .child(label(&p.name, TITLE, c.text).grow(1.))
        .child(label(p.activity().unwrap_or(""), META, c.muted));
        let mut group = col().w_full().max_w(720.).pb(13.).child(lead);
        for (worker, status) in active {
            group = group.child(worker_button(s, p, worker, status, c));
        }
        list = list.child(group);
        groups += 1;
    }
    if let Some(err) = &s.catalog_error {
        list = list.child(label(err, META, c.waiting).w_full().max_w(720.).wrap());
    } else if groups == 0 {
        list = list.child(
            label(
                if s.refresh.is_pending() {
                    "Loading…"
                } else {
                    "No work in flight"
                },
                LABEL,
                c.muted,
            )
            .w_full()
            .max_w(720.),
        );
    }
    page.child(list)
}
fn open_channels(c: &Colors) -> El {
    row()
        .key("open-channels")
        .min_h(44.)
        .items_center()
        .gap(7.)
        .px(6.)
        .role("button")
        .label("Open channels")
        .focusable(true)
        .child(label("‹", TITLE, c.muted))
        .child(label("Channels", LABEL, c.muted))
        .on_press(|s: &mut State| s.sidebar = true)
}
pub(super) fn view(s: &State, cx: &mut Cx<State>) -> El {
    let c = Colors::new(cx.system_dark());
    let width = cx.window_size().0;
    let narrow = s.embedded || width < 720.;
    let [top, right, bottom, left] = cx.safe_area();
    let rail_width = (width * 0.18).clamp(212., 244.);
    let inset = if narrow { 0. } else { 10. };
    let mut root = row()
        .w_full()
        .h_full()
        .fill(c.side)
        .gap(if narrow { 0. } else { 7. })
        .pt(top + inset)
        .pl(left)
        .pr(right + inset)
        .pb(bottom.max(cx.keyboard_inset()) + inset);
    if !narrow || s.sidebar {
        root = root.child(navigation(
            s,
            &c,
            if narrow {
                width - left - right
            } else {
                rail_width
            },
            narrow,
        ));
    }
    if narrow && s.sidebar {
        return root;
    }
    if s.in_flight {
        return root.child(flight_view(s, &c, narrow));
    }
    let project = match &s.page {
        Page::Main => None,
        Page::Project(id) | Page::Worker { project: id, .. } => {
            s.catalog.project_bots.iter().find(|c| &c.id == id)
        }
    };
    let in_worker = matches!(s.page, Page::Worker { .. });
    let worker = match &s.page {
        Page::Worker { thread, .. } => {
            project.and_then(|p| p.workers.iter().find(|w| &w.thread_id == thread))
        }
        _ => None,
    };
    let title = match &s.page {
        Page::Main => "Tot",
        Page::Project(_) => project.map(|p| p.name.as_str()).unwrap_or("Project"),
        Page::Worker { .. } => worker.map(|w| w.title.as_str()).unwrap_or(&s.worker_title),
    };
    let margin = if narrow { 16. } else { 40. };
    let panel_width = width - left - right - if narrow { 0. } else { rail_width + inset + 7. };
    let column = (panel_width - 2. * margin - if narrow { 0. } else { 2. }).clamp(1., 720.);
    let bubble_width = (column * if narrow { 0.88 } else { 0.78 }).max(80.);
    let mut header = col()
        .w(column)
        .py(if narrow { 6. } else { 14. })
        .items_start();
    if narrow {
        header = header.child(open_channels(&c));
    }
    if in_worker && let Some(p) = project {
        let target = Page::Project(p.id.clone());
        header = header.child(
            row()
                .min_h(44.)
                .items_center()
                .gap(7.)
                .role("button")
                .label(format!("Open project {}", p.name))
                .focusable(true)
                .child(mark(s, project, 19., &c))
                .child(
                    label(&p.name, LABEL, c.muted)
                        .shrink()
                        .min_w(0.)
                        .max_lines(2),
                )
                .on_press(move |s: &mut State| s.open(target.clone())),
        );
    }
    let mut heading = row()
        .key("conversation-heading")
        .w_full()
        .gap(10.)
        .items_center();
    if !in_worker {
        heading = heading.child(mark(s, project, 32., &c));
    }
    let mut headings = col()
        .min_w(0.)
        .grow(1.)
        .shrink()
        .items_start()
        .child(label(title, TITLE, c.text).w_full().max_lines(3));
    let activity = if in_worker {
        Some(
            worker
                .map(|w| format!("{} · {}", w.name(), w.run.activity().unwrap_or("Inactive")))
                .unwrap_or_else(|| "Worker · No current activity".into()),
        )
    } else {
        project.and_then(|p| p.activity()).map(str::to_owned)
    };
    let subtitle = activity.as_deref().unwrap_or(if project.is_some() {
        "Project bot"
    } else {
        "Main conversation"
    });
    headings = headings.child(label(subtitle, META, c.muted));
    header = col()
        .w_full()
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge)
        .child(header.child(heading.child(headings)));
    let mut transcript = col()
        .key("transcript")
        .w_full()
        .grow(1.)
        .shrink()
        .pt(16.)
        .pb(15.)
        .px(margin)
        .gap(18.)
        .items_center()
        .scroll(ScrollSpec { stick_bottom: true });
    let assistant = if in_worker {
        worker.map(|w| w.name()).unwrap_or("Worker")
    } else {
        title
    };
    let prose = rune_kit::MarkdownStyle::neutral(cx.system_dark())
        .text(c.text)
        .body_font(BODY)
        .link(c.action)
        .paragraph_margin(0., 9.);
    let mut previous_speaker = None;
    for (index, message) in s.messages.iter().enumerate() {
        let Some((speaker, body)) = message.presentation(&s.catalog, assistant) else {
            continue;
        };
        let mine = speaker == "You" && message.role == "user";
        let mut item = col()
            .key(format!("entry/{index}"))
            .w(column)
            .gap(5.)
            .items_start();
        if mine {
            let foldable = body.chars().count() > 460 || body.lines().count() > 7;
            let folded = foldable && !s.expanded_messages.contains(body);
            let mut copy = label(body, BODY, c.text)
                .wrap_anywhere()
                .max_w(bubble_width - 24.)
                .selectable(true);
            if folded {
                copy = copy.max_lines(4);
            }
            let mut bubble = col()
                .max_w(bubble_width)
                .shrink()
                .px(12.)
                .py(8.)
                .radius(12.)
                .fill(c.raised)
                .items_start()
                .child(copy);
            if foldable {
                let key = body.to_owned();
                bubble = bubble.child(
                    el().min_h(if narrow { 44. } else { 26. })
                        .center_y()
                        .role("button")
                        .label(if folded {
                            "Show full message"
                        } else {
                            "Show less"
                        })
                        .focusable(true)
                        .child(label(
                            if folded { "Show more" } else { "Show less" },
                            LABEL,
                            c.action,
                        ))
                        .on_press(move |s: &mut State| {
                            if !s.expanded_messages.remove(&key) {
                                s.expanded_messages.insert(key.clone());
                            }
                        }),
                );
            }
            item = item.items_end().child(bubble);
        } else {
            let content = rune_kit::Markdown::new(body)
                .autolink(true)
                .selectable(true)
                .on_link_tx(|_: &mut State, target, tx| {
                    if reqwest::Url::parse(target)
                        .is_ok_and(|u| matches!(u.scheme(), "https" | "http"))
                    {
                        let _ = tx.open_url(target);
                    }
                })
                .render(&prose);
            if speaker != assistant && previous_speaker != Some(speaker) {
                item = item.child(label(speaker, LABEL, c.muted));
            }
            item = item.child(content.w_full());
        }
        previous_speaker = Some(speaker);
        transcript = transcript.child(item);
    }
    let mut body = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .h_full()
        .radius(if narrow { 0. } else { 12. })
        .border(if narrow { 0. } else { 1. }, c.edge)
        .fill(c.bg)
        .items_center()
        .child(header)
        .child(transcript);
    for error in [s.history_error.as_ref(), s.delivery_errors.get(&s.page)]
        .into_iter()
        .flatten()
    {
        body = body.child(
            label(error, META, c.waiting)
                .w_full()
                .wrap_anywhere()
                .px(margin)
                .py(5.),
        );
    }
    if !in_worker && (s.page == Page::Main || project.is_some()) {
        if s.can_chat {
            let sending = s.deliveries.contains_key(&s.page);
            let ready = !s.editor.text.trim().is_empty()
                && s.editor.text.trim().chars().count() <= 20000
                && !sending;
            let composer = row()
                .key("composer")
                .w(column)
                .min_h(52.)
                .items_center()
                .gap(6.)
                .pl(14.)
                .pr(4.)
                .radius(10.)
                .border(1., c.edge)
                .fill(c.raised)
                .child(
                    text_input(&s.editor, BODY)
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .h(44.)
                        .py(11.)
                        .key("message")
                        .label(format!("Message {title}"))
                        .color(c.text)
                        .placeholder(format!("Message {title}"), c.muted)
                        .on_edit(|s: &mut State| &mut s.editor)
                        .on_submit(|s: &mut State, _| s.send()),
                )
                .child(
                    el().size(44., 44.)
                        .key("send-button")
                        .center()
                        .role("button")
                        .label(if sending {
                            "Sending message"
                        } else {
                            "Send message"
                        })
                        .focusable(true)
                        .disabled(!ready)
                        .child(
                            el().size(32., 32.)
                                .center()
                                .radius(10.)
                                .fill(if ready { c.action } else { c.active })
                                .child(label(
                                    if sending { "…" } else { "↑" },
                                    TITLE,
                                    if ready { c.bg } else { c.muted },
                                )),
                        )
                        .on_press(|s: &mut State| s.send()),
                );
            body = body.child(
                col()
                    .w_full()
                    .px(margin)
                    .pt(6.)
                    .pb(if narrow { 12. } else { 20. })
                    .items_center()
                    .child(composer),
            );
        } else {
            body = body.child(label("Read-only connection", META, c.muted).py(14.));
        }
    }
    root.child(body)
}
