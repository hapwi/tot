use super::*;
use crate::{
    hugeicons,
    work_area_context::{Category, ContextTab, Metric, Report},
};

fn count(n: u64) -> String {
    match n {
        0..=999 => n.to_string(),
        1000..=9999 => format!("{:.1}k", n as f64 / 1000.),
        10_000..=999_999 => format!("{:.0}k", n as f64 / 1000.),
        _ => format!("{:.2}M", n as f64 / 1_000_000.),
    }
}
fn exact(n: u64) -> String {
    let mut digits = n.to_string();
    let mut end = digits.len();
    while end > 3 {
        end -= 3;
        digits.insert(end, ',');
    }
    digits
}
fn share_text(tokens: u64, total: u64) -> String {
    if total == 0 {
        return "—".into();
    }
    let pct = 100. * tokens as f64 / total as f64;
    if tokens > 0 && pct < 0.1 {
        "<0.1%".into()
    } else if tokens < total && pct > 99.9 {
        ">99.9%".into()
    } else if tokens > total && pct < 100.1 {
        ">100%".into()
    } else {
        format!("{}%", (pct * 10.).round() / 10.)
    }
}
fn style(label: &str, c: &ThemeColors) -> (&'static Icon, Color) {
    let (glyph, [r, g, b]) = match label {
        "Thinking" => (&hugeicons::BRAIN, [185, 162, 108]),
        "Messages" => (&hugeicons::MESSAGE_SQUARE_TEXT, [177, 177, 181]),
        "Tools" => (&hugeicons::SETTINGS, [130, 148, 205]),
        "Project context" => (&hugeicons::FOLDER, [212, 153, 183]),
        "Shell" => (&hugeicons::TERMINAL, [102, 178, 134]),
        "Files" => (&hugeicons::FILE, [150, 176, 215]),
        "Tool catalog" => (&hugeicons::LAYOUT_GRID, [146, 152, 195]),
        "Skills" => (&hugeicons::BOOK_OPEN, [203, 149, 177]),
        "Summary" => (&hugeicons::MESSAGE_SQUARE_TEXT, [112, 171, 179]),
        "Code Mode" => (&hugeicons::SOURCE_CODE, [135, 164, 206]),
        "System" => (&hugeicons::SETTINGS, [176, 146, 201]),
        _ => (&hugeicons::MORE_HORIZONTAL, [144, 148, 156]),
    };
    let tone = Color {
        r: (r as f32 / 255.).powf(2.2),
        g: (g as f32 / 255.).powf(2.2),
        b: (b as f32 / 255.).powf(2.2),
        a: 1.,
    };
    (glyph, if c.dark { tone } else { tone.mix(c.text, 0.32) })
}
fn track(n: u64, total: u64, color: Color, c: &ThemeColors) -> El {
    let f = (n as f32 / total.max(1) as f32).min(1.);
    row()
        .h(4.)
        .radius(2.)
        .fill(c.edge)
        .child(el().h_full().grow(f * 100.).fill(color).radius(2.))
        .child(el().grow((1. - f) * 100.))
}
fn select<S: 'static>(node: El, cat: &Category, from_tile: bool, c: &ThemeColors, get: fn(&mut S) -> &mut WorkAreaState) -> El {
    let name = cat.label.clone();
    let qualifier = if cat.estimated { "about " } else { "" };
    let description = format!("{name} · {qualifier}{} tokens", exact(cat.tokens));
    let hover = rune::Curve::tween(0.12, rune::Easing::EASE_OUT);
    node.role("button")
        .hover_motion(hover, hover)
        .label(&description)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .focus_ring(2., 1., style(&cat.label, c).1)
        .press_fill(c.panel.mix(c.text, 0.26))
        .help(description)
        .on_press(move |s: &mut S| {
            if let Some(t) = get(s).context_mut() {
                t.selected = (t.from_tile != from_tile || t.selected.as_ref() != Some(&name))
                    .then(|| name.clone());
                t.from_tile = from_tile;
            }
        })
}
fn details(cat: &Category, c: &ThemeColors, small: bool) -> El {
    let (_, tone) = style(&cat.label, c);
    let total: u64 = cat.details.iter().map(|part| part.count).fold(0, u64::saturating_add);
    let caption = match cat.label.as_str() {
        "Thinking" if cat.estimated => "Estimated reasoning tokens. Private reasoning stays hidden.".into(),
        "Thinking" => "Reasoning tokens reported by the provider. Private reasoning stays hidden.".into(),
        _ if cat.details.is_empty() => "No itemized data for this reading.".into(),
        "Tool catalog" => format!("{total} tool definitions · available to the model"),
        "Tools" => format!("{total} direct calls · includes input and results"),
        "Code Mode" => format!("{total} code cells · includes nested tool results"),
        _ => format!("{} · {}{} tokens", cat.label, if cat.estimated { "≈" } else { "" }, exact(cat.tokens)),
    };
    let mut panel = col()
        .key(format!("context-details-{}", cat.label))
        .w_full().gap(7.).padding(12.).fill(c.panel.mix(tone, 0.04)).radius(6.)
        .child(txt(caption, META, c.secondary).wrap());
    for part in &cat.details {
        let mut line = row().w_full().items_center().gap(8.)
            .child(txt(&part.label, BODY, c.secondary).help(part.label.clone()).w(0.).grow(1.).min_w(0.).truncate());
        if part.count > 0 {
            line = line.child(txt(format!("×{}", part.count), META, c.secondary));
        }
        if !small {
            line = line.child(track(part.tokens, cat.tokens, tone, c).w(110.));
        }
        panel = panel.child(line.child(row().w(64.).justify_end().child(
            txt(format!("≈{}", exact(part.tokens)), META, c.text),
        )));
    }
    panel
}

fn chart<S: 'static>(
    report: &Report,
    metric: Metric,
    c: &ThemeColors,
    small: bool,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let title = match metric {
        Metric::Added => "Added over time",
        Metric::Total => "Context over time",
        Metric::Cache => "Cached input",
    };
    let mut modes = row().items_center().gap(2.);
    for (mode, name) in [
        (Metric::Added, "Added"),
        (Metric::Total, "Total"),
        (Metric::Cache, "Cache"),
    ] {
        modes = modes.child(chip_button(
            &format!("context-{name}"),
            name,
            mode == metric,
            c,
            move |s: &mut S| {
                if let Some(t) = get(s).context_mut() {
                    t.metric = mode;
                }
            },
        ));
    }
    let head = row().w_full().items_center().gap(6.)
        .child(txt(if small { "History" } else { title }, LABEL, c.text).grow(1.).min_w(0.).truncate())
        .child(modes);
    let turns = &report.turns;
    let start = turns.len().saturating_sub(if small { 40 } else { 96 });
    let values: Vec<_> = (start..turns.len())
        .map(|i| match metric {
            Metric::Added if i == 0 && turns[i].ordinal > 1 => None,
            Metric::Added => {
                Some(turns[i].used as i64 - if i == 0 { 0 } else { turns[i - 1].used as i64 })
            }
            Metric::Total => Some(turns[i].used as i64),
            Metric::Cache => turns[i].cached.map(|n| n as i64),
        })
        .collect();
    let peak = values.iter().flatten().map(|v| v.unsigned_abs()).max();
    let body = col().w_full().gap(5.).child(head);
    let Some(peak) = peak else {
        return body.child(txt("No readings reported.", BODY, c.muted));
    };
    let mut bars = row().items_end().h(52.).w_full().gap(2.);
    for (i, value) in values.iter().enumerate() {
        let v = value.unwrap_or(0);
        let color = if value.is_none() {
            c.edge
        } else if v < 0 {
            c.paused
        } else if metric != Metric::Total {
            style("Shell", c).1
        } else {
            style("Tools", c).1
        };
        let h = 50. * v.unsigned_abs() as f32 / peak.max(1) as f32;
        bars = bars.child(
            col().w(0.).grow(1.).h_full().justify_end()
                .hover_fill(c.panel.mix(c.text, 0.075))
                .child(el().w_full().h(h.max(2.)).radius(1.)
                    .fill(if i + 1 == values.len() { color.mix(c.text, 0.24) } else { color }))
                .help(format!(
                    "#{} · {}",
                    turns[start + i].ordinal,
                    value.map_or("Unavailable".into(), |n| {
                        if metric == Metric::Added { format!("{n:+} tokens") } else { format!("{n} tokens") }
                    })
                )),
        );
    }
    let last = turns.last().unwrap();
    body.child(
        col()
            .w_full()
            .padding(10.)
            .gap(5.)
            .radius(8.)
            .fill(c.panel.mix(c.text, 0.018))
            .child(bars)
            .child(
                row()
                    .w_full()
                    .child(txt(format!("#{}", turns[start].ordinal), META, c.muted).grow(1.))
                    .child(txt(format!("Peak {}", count(peak)), META, c.secondary))
                    .child(el().grow(1.))
                    .child(txt(
                        format!(
                            "#{} · {}",
                            last.ordinal,
                            values
                                .last()
                                .copied()
                                .flatten()
                                .map_or("—".into(), |n| if n < 0 {
                                    format!("−{}", count(n.unsigned_abs()))
                                } else if metric == Metric::Added && n > 0 {
                                    format!("+{}", count(n as u64))
                                } else {
                                    count(n as u64)
                                })
                        ),
                        META,
                        c.secondary,
                    )),
            ),
    )
}

fn usage_head(used: u64, limit: u64, c: &ThemeColors) -> El {
    let pct = used as f32 * 100. / limit as f32;
    let tone = if pct >= 90. { c.error } else if pct >= 80. { c.waiting } else { c.working };
    let exact_total = format!("{} / {} tokens", exact(used), exact(limit));
    let label = format!("· {} / {}", count(used), count(limit));
    row().items_center().gap(7.).min_w(0.).shrink()
        .child(crate::desktop_surfaces::ui::meter_arc(pct, 20., 2.5, tone, c))
        .child(txt(share_text(used, limit), TextStyle::new(17., 600.), c.text))
        .child(txt(label, LABEL, c.secondary).min_w(0.).shrink().truncate().help(exact_total))
}

fn provider_usage(data: &Report, used: u64, c: &ThemeColors) -> El {
    let mut summary = col().w_full().gap(7.);
    if let Some(limit) = data.limit.filter(|n| *n > 0) {
        // Each segment uses the full window as its denominator, including unitemized tokens.
        let mut rail = row().key("context-capacity").w_full().h(4.).fill(c.panel.mix(c.text, 0.045)).clip_rounded(2.);
        let mut remaining = used.min(limit);
        for cat in &data.categories {
            let n = cat.tokens.min(remaining);
            if n == 0 { continue; }
            remaining -= n;
            rail = rail.child(el().h_full().grow(n as f32)
                .fill(style(&cat.label, c).1));
        }
        if remaining > 0 {
            rail = rail.child(el().h_full().grow(remaining as f32).fill(c.secondary));
        }
        let free = limit.saturating_sub(used);
        summary = summary.child(rail.child(el().grow(free as f32))
            .help(format!("{} tokens available", exact(free))));
    }
    summary
}

fn breakdown<S: 'static>(
    tab: &ContextTab,
    categories: &[&Category],
    used: u64,
    c: &ThemeColors,
    small: bool,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let known = categories.iter().map(|cat| cat.tokens).fold(0, u64::saturating_add);
    let remaining = used.saturating_sub(known);
    let mut section = col().key("context-coverage").w_full().gap(6.);
    let mut heading = row().w_full().items_center()
        .child(txt("Context used", LABEL, c.text).grow(1.));
    if known > 0 && remaining > 0 && remaining <= known {
        heading = heading.child(txt(format!("≈{} unitemized", exact(remaining)), META, c.secondary));
    }
    section = section.child(heading);
    if remaining > known {
        let note = if known == 0 {
            format!("The provider reported {} tokens without a category breakdown.", exact(used))
        } else {
            format!("About {} tokens are included in the provider total but not itemized.", exact(remaining))
        };
        section = section.child(txt(note, BODY, c.secondary).w_full().wrap());
    }
    if categories.len() < 2 || remaining > known {
        return section;
    }

    let compact = small || BODY_W.with(|w| w.get() < 560.);
    let columns = if compact { 2 } else { 4 };
    let cards = if compact && categories.len() == 3 { 2 } else { categories.len().min(4) };
    let mut tiles = col().key("context-tiles").w_full().gap(4.);
    for group in categories[..cards].chunks(columns) {
        let mut line = row().w_full().gap(3.);
        let total = group.iter().map(|cat| cat.tokens as f32).sum::<f32>();
        for cat in group {
            let (glyph, tone) = style(&cat.label, c);
            let selected = tab.selected.as_ref() == Some(&cat.label);
            let tile = col()
                .key(format!("context-tile-{}", cat.label))
                .w(0.).grow(if compact { 1. } else { cat.tokens as f32 / total * 100. })
                .min_w(if compact { 0. } else { 106. })
                .h(if compact { 72. } else { 88. }).padding(9.).radius(6.)
                .border(1., if selected { tone } else { c.panel.mix(tone, 0.32) })
                .gradient(c.panel.mix(tone, 0.25), c.panel.mix(tone, 0.14))
                .hover_fill(c.panel.mix(tone, 0.38))
                .child(row().w_full().items_center().gap(5.)
                    .child(icon(glyph, 14.).color(tone))
                    .child(txt(&cat.label, TAB_FONT, c.text).min_w(0.).shrink().truncate()))
                .child(el().grow(1.))
                .child(row().w_full().items_center().gap(5.)
                    .child(txt(share_text(cat.tokens, used), TextStyle::new(16., 600.), c.text))
                    .child(txt(count(cat.tokens), META, c.secondary).min_w(0.).shrink().truncate()));
            line = line.child(select(tile, cat, true, c, get));
        }
        tiles = tiles.child(line);
    }
    section = section.child(tiles);
    if tab.from_tile && let Some(cat) = categories[..cards].iter().find(|cat| tab.selected.as_ref() == Some(&cat.label)) {
        section = section.child(details(cat, c, small));
    }
    section
}

pub(super) fn view<S: 'static>(
    tab: &ContextTab,
    c: &ThemeColors,
    small: bool,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut body = col()
        .key("context-report")
        .w_full()
        .h_full()
        .padding(if small { 12. } else { 16. })
        .gap(10.)
        .scroll(ScrollSpec::default());
    let refresh = viewer_action(
        "context-refresh",
        if tab.loading() { "Updating breakdown…" } else { "Refresh context" },
        &hugeicons::REFRESH,
        tab.loading(),
        c,
        move |s: &mut S, _| {
            if let Some(t) = get(s).context_mut() && !t.loading() {
                t.refresh = true;
            }
        },
    );
    let mut head = row().key("context-header").items_center().w_full().gap(6.);
    let Some(data) = &tab.report else {
        if let Some((used, limit)) = tab.meter {
            head = head.child(usage_head(used, limit, c));
        } else {
            head = head.child(txt("Context", TITLE, c.text));
        }
        body = body.child(head.child(el().grow(1.)).child(refresh));
        if let Some((used, limit)) = tab.meter {
            body = body.child(track(used, limit, c.working, c).w_full());
        }
        return body.child(txt(tab.error.as_deref().unwrap_or("Loading breakdown…"), META, c.secondary).wrap());
    };
    let used = data.used.unwrap_or(0);
    let limit = data.limit.filter(|m| *m > 0);
    head = head.child(match (data.used, limit) {
        (Some(n), Some(max)) => usage_head(n, max, c),
        (Some(n), _) => txt(format!("{} tokens", exact(n)), TITLE, c.text),
        _ => txt("Context", TITLE, c.text),
    });
    let mut compact_usage = None;
    if let Some(input) = data.input {
        let mut totals = format!("Input {}", exact(input));
        if let Some(turn) = data.turns.last()
            && turn.used == used && turn.input == Some(input)
            && let Some(output) = turn.output
            && input.checked_add(output) == Some(used)
        {
            totals.push_str(&format!(" · Output {}", exact(output)));
        }
        if let Some(cached) = data.cached.filter(|n| input > 0 && *n <= input) {
            let cache = format!("Cache hit {}", share_text(cached, input));
            let help = format!("{totals} · {} cached tokens", exact(cached));
            if small {
                compact_usage = Some(row().w_full().items_center().gap(6.)
                    .child(txt(totals, META, c.secondary).w(0.).grow(1.).truncate())
                    .child(txt(cache, META, c.secondary)).help(help));
            } else {
                head = head.child(txt(format!("· {cache}"), META, c.secondary)
                    .min_w(0.).shrink().truncate().help(help));
            }
        } else {
            compact_usage = Some(txt(totals, META, c.secondary));
        }
    }
    head = head
        .child(el().grow(1.))
        .child(chip_button(
            "context-raw",
            if tab.raw { "Chart" } else { "Raw" },
            tab.raw,
            c,
            move |s: &mut S| {
                if let Some(t) = get(s).context_mut() {
                    t.raw = !t.raw;
                }
            },
        ))
        .child(viewer_action(
            "context-export",
            "Download context report",
            &hugeicons::DOWNLOAD,
            false,
            c,
            move |s: &mut S, tx| {
                let Some(bytes) = get(s)
                    .context_mut()
                    .and_then(|t| t.report.as_ref())
                    .and_then(|r| serde_json::to_vec_pretty(r).ok())
                else {
                    return;
                };
                tx.save_file(
                    rune::FileDialogOptions {
                        title: "Save context report".into(),
                        file_name: Some("context.json".into()),
                        ..Default::default()
                    },
                    move |s: &mut S, path, _| {
                        let error = match path {
                            Ok(Some(path)) => {
                                std::fs::write(path, &bytes).err().map(|e| e.to_string())
                            }
                            Ok(None) => None,
                            Err(e) => Some(e.to_string()),
                        };
                        if let Some(t) = get(s).context_mut() {
                            t.error = error;
                        }
                    },
                );
            },
        ))
        .child(refresh);
    body = body.child(head);

    if let Some(e) = &tab.error {
        body = body.child(txt(e, BODY, c.paused).wrap());
    }
    if tab.raw {
        return body.child(
            txt(
                serde_json::to_string_pretty(data).unwrap_or_default(),
                TextStyle::new(12., 400.).lh(18.).mono(),
                c.text,
            )
            .wrap(),
        );
    }
    if data.used.is_none() {
        return body.child(
            txt(
                "This provider hasn’t reported context usage for this conversation.",
                BODY,
                c.secondary,
            )
            .wrap(),
        );
    }
    if limit.is_some() {
        body = body.child(provider_usage(data, used, c));
    }

    body = body.children(compact_usage);
    if used == 0 {
        return if data.turns.is_empty() { body } else { body.child(chart(data, tab.metric, c, small, get)) };
    }
    let categories: Vec<_> = data.categories.iter()
        .filter(|cat| cat.label != "Unattributed" && cat.tokens > 0)
        .collect();
    body = body.child(breakdown(tab, &categories, used, c, small, get));
    if !data.turns.is_empty() {
        body = body.child(chart(data, tab.metric, c, small, get));
    }
    for (title, setup) in [("Session", false), ("Setup & rules", true)] {
        let rows: Vec<_> = categories.iter().copied().filter(|cat| {
            matches!(cat.label.as_str(), "Project context" | "System" | "Tool catalog" | "Skills") == setup
        }).collect();
        if rows.is_empty() {
            continue;
        }
        let total = rows.iter().map(|cat| cat.tokens).fold(0, u64::saturating_add);
        let mut list = col().w_full().gap(1.);
        for cat in rows {
            let (glyph, tone) = style(&cat.label, c);
            let active = tab.selected.as_ref() == Some(&cat.label);
            let expanded = active && !tab.from_tile;
            let line = row()
                .key(format!("context-row-{}", cat.label))
                .w_full()
                .h(34.)
                .items_center()
                .px(10.)
                .gap(8.)
                .radius(6.)
                .expanded(expanded)
                .fill(if active { c.panel.mix(tone, 0.16) } else { c.panel.alpha(0.) })
                .hover_fill(c.panel.mix(c.text, 0.065))
                .child(icon(glyph, 14.).color(tone))
                .child(
                    txt(&cat.label, BODY, c.text)
                        .w(0.)
                        .grow(1.)
                        .min_w(0.)
                        .truncate(),
                )
                .child(track(cat.tokens, used, tone, c).w(if small { 18. } else { 110. }))
                .child(row().w(54.).justify_end().child(txt(
                    if active {
                        exact(cat.tokens)
                    } else {
                        count(cat.tokens)
                    },
                    LABEL,
                    c.text,
                )))
                .child(row().w(48.).justify_end().child(txt(
                    share_text(cat.tokens, used),
                    META,
                    c.secondary,
                )))
                .child(icon(if expanded { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12.).color(c.muted));
            list = list.child(select(line, cat, false, c, get));
            if expanded {
                list = list.child(details(cat, c, small));
            }
        }
        body = body.child(
            col()
                .w_full()
                .gap(6.)
                .child(
                    row()
                        .w_full()
                        .child(txt(title, LABEL, c.secondary).grow(1.))
                        .child(txt(count(total), META, c.muted)),
                )
                .child(list),
        );
    }
    if categories.iter().any(|cat| cat.estimated) {
        body = body.child(txt("Category sizes are estimates. Each share is based on all tokens used.", META, c.muted).wrap());
    }
    body
}
